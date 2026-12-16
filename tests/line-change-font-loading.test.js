const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { getRequestedCssWeight, getEffectiveItalic } = require('../src/config-utils');

const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');
const loader = source.slice(source.indexOf('  function lineFaceKey('), source.indexOf('  globalThis.AFFOLineChange.connect('));
const style = source.slice(source.indexOf('  function getWantedGoogleFontStyle('), source.indexOf('  function shouldLoadGoogleFontFaceEntry('));
const success = source.slice(source.indexOf('  function isFontLoadSuccess('), source.indexOf('  function getFontLoadByteLength('));

function harness() {
    const requests = [], loads = [];
    const context = vm.createContext({
        pageFonts: new Map(), fontsCurrentlyLoading: Object.create(null),
        getRequestedCssWeight, getEffectiveItalic,
        shouldTreatFontConfigAsLocal: config => config.fontSource === 'local',
        shouldUseFontFaceOnly: () => true,
        scheduleFontCleanup() {}, debugLog() {},
        browser: { runtime: { async sendMessage(message) { requests.push(message.fontName); } } },
        AFFOLineChange: { hasTarget: config => config === context.current },
        tryFontFaceAPI(config) {
            loads.push(config);
            return context.results;
        },
        results: [{ ok: true }],
    });
    vm.runInContext(loader + style + success, context);
    function edit(changes = {}, refresh = false) {
        context.current = { fontName: 'Noto Sans', ...changes };
        return context.loadFont(context.current, 'line-change', refresh);
    }
    return { context, requests, loads, edit };
}

test('LC presentation edits reuse pending and registered faces without a catalog lookup', async () => {
    const { requests, loads, edit } = harness();
    await Promise.all([edit(), edit({ fontSize: 19 })]);
    await edit({ fontSizeScale: 120, fontColor: '#123456', letterSpacing: 0, lineHeight: 1.5 });
    await edit({ fontWeight: 400, variableAxes: { wdth: 80, wght: 600 } });
    assert.deepEqual(requests, ['Noto Sans']);
    assert.equal(loads.length, 1);
});

test('LC selects new weights, styles, sources and families and honors forced refresh', async () => {
    const { requests, loads, edit } = harness();
    await edit();
    await edit({ variableAxes: { wght: 600 } });
    await edit({ fontWeight: 600, variableAxes: { ital: 1 } });
    await edit({ fontWeight: 600, fontStyle: 'italic', fontSize: 30 });
    assert.equal(requests.length, 3);
    await edit({ fontWeight: 600, fontStyle: 'italic', fontSource: 'local' });
    assert.equal(requests.length, 4);
    assert.equal(loads.length, 3);
    await edit({ fontWeight: 600, fontStyle: 'italic' });
    await edit({ fontWeight: 600, fontStyle: 'italic' }, true);
    await edit({ fontName: 'Inter' });
    assert.equal(loads.length, 6);
});

test('LC replays only the still-active face when a slider changes during loading', async () => {
    const { edit, loads } = harness();
    await Promise.all([edit(), edit({ fontWeight: 500 }), edit({ fontWeight: 600 })]);
    assert.deepEqual(loads.map(config => config.fontWeight), [undefined, 600]);
});

test('LC retries incomplete loads and rechecks coverage after invalidation or retirement', async () => {
    const { context, edit, requests } = harness();
    context.results = [{ ok: true }, { ok: false }];
    await edit();
    context.results = undefined;
    await edit();
    context.results = [{ ok: true }];
    await edit();
    await edit();
    assert.equal(requests.length, 3);
    context.invalidateFontReuse('Noto Sans');
    await edit();
    context.pageFonts.clear();
    await edit();
    assert.equal(requests.length, 5);
});
