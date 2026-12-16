const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { getStoredFontConfigsToWarm } = require('../src/font-warm-utils.js');

const font = fontName => ({ fontName, variableAxes: {} });

describe('font-warm-utils stored mode selection', () => {
    it('uses an unambiguous body entry even when the global mode is stale', () => {
        assert.deepEqual(getStoredFontConfigsToWarm({
            body: font('Lora'),
        }, 'third-man-in', 'third-man-in'), [font('Lora')]);
    });

    it('uses only present TMI positions even when the global mode is stale', () => {
        assert.deepEqual(getStoredFontConfigsToWarm({
            serif: font('Lora'),
            sans: font('Andika'),
        }, 'body-contact', 'body-contact'), [font('Lora'), font('Andika')]);
    });

    it('uses the current view to disambiguate a mixed body entry', () => {
        assert.deepEqual(getStoredFontConfigsToWarm({
            body: font('Lora'),
            sans: font('Andika'),
        }, 'body-contact', 'third-man-in'), [font('Lora')]);
    });

    it('uses the current view to disambiguate a mixed TMI entry', () => {
        assert.deepEqual(getStoredFontConfigsToWarm({
            body: font('Lora'),
            serif: font('Source Serif 4'),
            sans: font('Andika'),
            mono: font('Roboto Mono'),
        }, 'third-man-in', 'body-contact'), [font('Source Serif 4'), font('Andika'), font('Roboto Mono')]);
    });

    it('falls back to the legacy applied mode when Face-off is visible', () => {
        assert.deepEqual(getStoredFontConfigsToWarm({
            body: font('Lora'),
            sans: font('Andika'),
        }, 'faceoff', 'third-man-in'), [font('Andika')]);
    });

    it('warms all present positions for ambiguous mixed legacy data', () => {
        assert.deepEqual(getStoredFontConfigsToWarm({
            body: font('Lora'),
            serif: font('Source Serif 4'),
            mono: font('Roboto Mono'),
        }, 'faceoff', undefined), [font('Lora'), font('Source Serif 4'), font('Roboto Mono')]);
    });

    it('ignores missing and nameless configurations', () => {
        assert.deepEqual(getStoredFontConfigsToWarm(null), []);
        assert.deepEqual(getStoredFontConfigsToWarm({
            body: {},
            sans: font('Andika'),
            mono: null,
        }), [font('Andika')]);
    });
});

describe('Line Change document-start warming', () => {
    const { setImmediate } = require('node:timers/promises');
    const fs = require('node:fs');
    const vm = require('node:vm');
    const { getRequestedCssWeight, getEffectiveItalic } = require('../src/config-utils');
    const toolbar = fs.readFileSync(require.resolve('../src/left-toolbar.js'), 'utf8');
    const warm = toolbar.slice(toolbar.indexOf('    function normalizeLocalFontsValue('),
        toolbar.indexOf('    function getSrouletteLabel('));
    const preload = toolbar.slice(toolbar.indexOf('    (function earlyFontPreload()'), toolbar.indexOf('    function createLeftToolbar()'));
    const rule = target => ({ source: 'Arial', target });

    async function requestsFor(data) {
        const requests = [];
        vm.runInNewContext(warm + preload, {
            AFFOFontWarmUtils: require('../src/font-warm-utils'),
            AFFOLocalFontUtils: require('../src/local-font-utils'),
            AFFOScopeUtils: require('../src/scope-utils'),
            AFFOStartup: { read: async () => data },
            getRequestedCssWeight, getEffectiveItalic,
            location: { hostname: 'x.com', pathname: '/home/feed' },
            waitForItEnabled: false,
            sendWaitForItStateToIframe() {},
            async sendRuntimeMessageWithRetry(message) { requests.push(message); },
            affoDebugWarn: (message, error) => { throw error; },
        });
        await setImmediate();
        return requests;
    }

    it('uses saved targets with stale mode state and disambiguates mixed entries', () => {
        const target = font('Noto Sans');
        const entry = { lineChange: [rule(target)] };
        assert.deepEqual(getStoredFontConfigsToWarm(entry, 'body-contact'), [target]);
        entry.body = font('Lora');
        assert.deepEqual(getStoredFontConfigsToWarm(entry, 'line-change'), [target]);
        assert.deepEqual(getStoredFontConfigsToWarm(entry, 'faceoff', 'body-contact'), [entry.body]);
    });

    it('warms each effective remote face once in the matching directory', async () => {
        const normal = font('Noto Sans');
        const bold = { ...normal, variableAxes: { wght: 700 } };
        const italic = { ...normal, fontStyle: 'italic' };
        const requests = await requestsFor({
            affoLocalFonts: ['Installed'],
            affoApplyMap: {
                'x.com': { body: font('Lora') },
                'x.com/home/': { lineChange: [
                    normal, { ...normal, fontSize: 20, fontWeight: 400 }, bold, italic,
                    { ...normal, variableAxes: { ital: 1 } }, { ...font('Arial'), fontSource: 'local' },
                    font('Installed'), { kind: 'sroulette', pool: 'sans' }, { fontSize: 24 }, null
                ].map(rule) },
            },
        });
        assert.deepEqual(requests.map(request => request.fontConfig), [normal, bold, italic]);
        assert.ok(requests.every(request => request.type === 'affoWarmFontFace' && request.fontName === 'Noto Sans'));
    });

    it('does not warm Wait For It domains', async () => {
        assert.deepEqual(await requestsFor({
            affoApplyMap: { 'x.com': { lineChange: [rule(font('Noto Sans'))] } },
            affoWaitForItDomains: ['x.com'],
        }), []);
    });
});
