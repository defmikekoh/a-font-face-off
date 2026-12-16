const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { getRequestedCssWeight, getEffectiveItalic } = require('../src/config-utils');
const AFFOFontSwapUtils = require('../src/font-swap-utils');

const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');
const functions = [
    ['sharedGoogleWeightRange', 'capturePreparedFontSwapAnchor'],
    ['getWantedGoogleFontStyle', 'shouldLoadGoogleFontFaceEntry'],
    ['invalidateFontReuse', 'loadFont'],
].map(([start, end]) => source.slice(source.indexOf('  function ' + start + '('),
    source.indexOf('  function ' + end + '('))).join('\n');
const face = (min, max, style = 'normal') => ({ style, weightInfo: { min, max } });
const font = (fontWeight, extra) => ({ fontName: 'Test', fontWeight, ...extra });

function harness(entries) {
    const loads = [], checks = [];
    const resource = { readyKeys: new Set() };
    const context = vm.createContext({
        AFFOFontSwapUtils, getRequestedCssWeight, getEffectiveItalic,
        configuredFontReadyPromises: {}, fontsCurrentlyLoading: {},
        pageFonts: new Map([['Test', resource]]),
        shouldUseFontFaceOnly: () => true, shouldTreatFontConfigAsLocal: config => config.fontSource === 'local',
        debugLog() {},
        loadFont(config) {
            loads.push(config);
            const loading = Promise.resolve().then(() => {
                resource.variableFace = context.sharedGoogleWeightRange(entries, config);
                delete context.fontsCurrentlyLoading.Test;
            });
            context.fontsCurrentlyLoading.Test = loading;
            return loading;
        },
        async waitForDocumentFontFaces(config) { checks.push(config); },
    });
    vm.runInContext(functions, context);
    return { context, loads, checks, ready: context.waitForConfiguredFontReady };
}

test('simultaneous TMI panels share readiness, including a variable weight within the same registered range', async () => {
    const { loads, checks, ready } = harness([face(100, 900), face(100, 900), face(400, 400, 'italic')]);
    const first = ready(font(400), 'serif');
    assert.equal(ready(font(400, { fontSize: 22 }), 'sans'), first);
    await Promise.all([first, ready(font(550), 'mono')]);
    await ready(font(700), 'body');
    await ready(font(undefined, { variableAxes: { wght: 900 } }), 'sans');
    assert.equal(loads.length, 1);
    assert.equal(checks.length, 1);
});

test('different static faces requested concurrently load independently', async () => {
    const { loads, checks, ready } = harness([face(400, 400), face(600, 600)]);
    await Promise.all([ready(font(400), 'serif'), ready(font(600), 'sans')]);
    assert.deepEqual(loads.map(config => config.fontWeight), [400, 600]);
    assert.deepEqual(checks, loads);
});

test('mixed ranges, missing bold coverage and out-of-range weights require new checks', async () => {
    for (const entries of [[face(100, 900), face(400, 700)], [face(100, 600)], [face(100, 900), face(500, 500)]]) {
        const { ready, loads } = harness(entries);
        await ready(font(400), 'sans');
        await ready(font(500), 'sans');
        assert.equal(loads.length, 2);
    }
    const { ready, loads } = harness([face(300, 700)]);
    await ready(font(400), 'sans');
    await ready(font(800), 'sans');
    assert.equal(loads.length, 2);
});

test('style changes and expired subset observation recheck the face', async () => {
    const { ready, loads, context } = harness([face(100, 900), face(100, 900, 'italic')]);
    await ready(font(400), 'sans');
    await ready(font(400, { fontStyle: 'italic' }), 'sans');
    await ready(font(600, { variableAxes: { ital: 1 } }), 'serif');
    assert.equal(loads.length, 2);
    context.invalidateFontReuse('Test');
    await ready(font(600, { fontStyle: 'italic' }), 'serif');
    assert.equal(loads.length, 3);
});

test('a shared readiness failure can be retried from another panel', async () => {
    const { ready, loads, context } = harness([face(100, 900)]);
    context.waitForDocumentFontFaces = async () => { throw new Error('unavailable'); };
    await assert.rejects(ready(font(400), 'sans'), /unavailable/);
    context.waitForDocumentFontFaces = async () => {};
    await ready(font(400), 'serif');
    assert.equal(loads.length, 2);
});

test('a failed variable load does not substitute its weight for a later retry', async () => {
    const { ready, loads, context } = harness([face(100, 900)]);
    context.waitForDocumentFontFaces = async () => { throw new Error('unavailable'); };
    await assert.rejects(ready(font(400), 'sans'), /unavailable/);
    context.waitForDocumentFontFaces = async () => {};
    await ready(font(550), 'serif');
    await ready(font(600), 'sans');
    assert.deepEqual(loads.map(config => config.fontWeight), [400, 550]);
});
