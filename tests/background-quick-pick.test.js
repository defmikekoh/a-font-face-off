const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate } = require('node:timers');
const AFFOSroulette = require('../src/sroulette-utils.js');
const AFFOPageFontUtils = require('../src/page-font-utils.js');

function clone(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
}

const { buildVariableTestFont, buildNamedTestFont } = require('./variable-font-fixture');

function createStorage(seed = {}) {
    const data = clone(seed);
    return {
        data,
        local: {
            async get(keys) {
                if (keys === undefined || keys === null) return clone(data);
                if (typeof keys === 'string') return { [keys]: clone(data[keys]) };
                if (Array.isArray(keys)) {
                    const out = {};
                    keys.forEach(key => { out[key] = clone(data[key]); });
                    return out;
                }
                return {};
            },
            async set(items) {
                Object.entries(items).forEach(([key, value]) => {
                    data[key] = clone(value);
                });
            },
            async remove(keys) {
                (Array.isArray(keys) ? keys : [keys]).forEach(key => {
                    delete data[key];
                });
            }
        },
        onChanged: {
            addListener() {}
        }
    };
}

function loadBackground(seed = {}, options = {}) {
    const storage = createStorage(seed);
    const cssOps = [];
    const titleOps = [];
    const tabsSeed = clone(options.tabs || []);
    const matchesTabQuery = (tab, queryInfo = {}) => {
        if (queryInfo.active != null && !!tab.active !== !!queryInfo.active) return false;
        if (queryInfo.currentWindow != null && !!tab.currentWindow !== !!queryInfo.currentWindow) return false;
        if (queryInfo.lastFocusedWindow != null && !!tab.lastFocusedWindow !== !!queryInfo.lastFocusedWindow) return false;
        return true;
    };
    const browserStub = {
        storage: {
            local: storage.local,
            session: createStorage().local,
            onChanged: storage.onChanged
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: options.permissions || ['webRequestBlocking'] }),
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
            onConnect: { addListener(listener) { options.onConnect?.(listener); } },
            sendMessage() { return Promise.resolve(); }
        },
        tabs: {
            query(queryInfo = {}) { return Promise.resolve(clone(tabsSeed.filter(tab => matchesTabQuery(tab, queryInfo)))); },
            get(tabId) { return Promise.resolve(clone(tabsSeed.find(tab => tab.id === tabId))); },
            sendMessage() { return Promise.resolve({ success: true }); },
            create() { return Promise.resolve({ id: 1 }); },
            onRemoved: { addListener() {} },
            onActivated: { addListener() {} },
            onUpdated: { addListener() {} }
        },
        scripting: {
            insertCSS(details) {
                const { target, ...css } = details;
                cssOps.push({ op: 'insertCSS', tabId: target.tabId, details: clone(css) });
                return Promise.resolve();
            },
            removeCSS(details) {
                const { target, ...css } = details;
                cssOps.push({ op: 'removeCSS', tabId: target.tabId, details: clone(css) });
                return Promise.resolve();
            }
        },
        windows: {
            onFocusChanged: { addListener() {} }
        },
        alarms: {
            create() { return Promise.resolve(); },
            clear() { return Promise.resolve(); },
            onAlarm: { addListener() {} }
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); }
        },
        action: {
            openPopup() { return Promise.resolve(); },
            setTitle(details) {
                titleOps.push(clone(details));
                return Promise.resolve();
            }
        }
    };

    Object.assign(browserStub, options.requestApis || {});

    const context = vm.createContext({
        console,
        browser: browserStub,
        self: { addEventListener() {} },
        navigator: { onLine: true, userAgent: 'node-test', ...options.navigator },
        fetch: options.fetch || (async () => ({ ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) })),
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        AbortController: globalThis.AbortController,
        atob: globalThis.atob,
        Uint8Array, // Share the parser’s realm for decoded ArrayBuffers.
        URL: globalThis.URL,
        URLSearchParams,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        AFFOSroulette,
        AFFOScopeUtils: require('../src/scope-utils.js'),
        AFFOPageFontUtils,
        AFFOFontFaceUtils: require('../src/font-face-utils'),
        affoParseGfMetadataText: () => ({}),
        affoGetMetadataFamilies: () => [],
        buildCss2UrlForFamily: () => '',
        generateThirdManInCSS: () => '/* css */'
    });

    const messaging = fs.readFileSync(path.join(__dirname, '..', 'src', 'messaging-utils.js'), 'utf8');
    vm.runInContext(messaging, context);
    const configSourcePath = path.join(__dirname, '..', 'src', 'config-utils.js');
    const blockJavascriptUtilsPath = path.join(__dirname, '..', 'src', 'block-javascript-utils.js');
    const runtimeSourcePath = path.join(__dirname, '..', 'src', 'background-font-runtime.js');
    const sourcePath = path.join(__dirname, '..', 'src', 'background.js');
    const source = fs.readFileSync(configSourcePath, 'utf8') + '\n' + fs.readFileSync(blockJavascriptUtilsPath, 'utf8') + '\n' + fs.readFileSync(runtimeSourcePath, 'utf8') + '\n' + fs.readFileSync(sourcePath, 'utf8');
    vm.runInContext(source, context, { filename: 'background.js' });

    return { context, storage, cssOps, titleOps };
}

describe('Firefox Android editor tabs', () => {
    function setup() {
        const tabs = [{ id: 1, url: 'https://one.test/' }, { id: 2, url: 'https://two.test/' }];
        let clicked;
        const removed = [];
        let active;
        const { context, storage } = loadBackground({}, {
            navigator: { userAgent: 'Android Firefox/158', locks: { request: (_, fn) => fn() } },
            requestApis: {
                action: {
                    setPopup: async ({ popup }) => assert.equal(popup, ''),
                    onClicked: { addListener: fn => { clicked = fn; } }
                },
                tabs: {
                    onRemoved: { addListener: fn => removed.push(fn) },
                    query: async () => tabs,
                    create: async ({ url }) => {
                        const tab = { id: tabs.length + 1, url };
                        tabs.push(tab);
                        return tab;
                    },
                    update: async id => { active = id; },
                    remove: async id => tabs.splice(tabs.findIndex(tab => tab.id === id), 1)
                }
            }
        });
        return { tabs, clicked, removed, storage, active: () => active, send: context.self.affoHandleRuntimeMessage };
    }

    it('pairs menu and toolbar by sender, keeps the editor on return and closes only its own pair', async () => {
        const { tabs, clicked, removed, active, send } = setup();
        await clicked(tabs[0]);
        await clicked(tabs[1]);
        const editor = tabs[2];
        editor.url = editor.url.replace('editor-return.html', 'popup.html') + '#editor';
        await send({ type: 'openPopupFallback', sourceTabId: 2 }, { tab: tabs[0] });
        assert.equal(active(), editor.id);
        assert.equal(tabs.length, 4);
        await send({ type: 'affoReturnToSource' }, { tab: editor });
        assert.equal(active(), 1);
        assert.equal(tabs.length, 4);
        for (const fn of removed) await fn(2);
        assert.deepEqual(tabs.map(t => t.id), [1, 2, 3]);
        await send({ type: 'affoReturnToSource', close: true }, { tab: editor });
        assert.deepEqual(tabs.map(t => t.id), [1, 2]);
    });

    it('shows the editor indicator only for the paired article, even with two tabs on one URL', async () => {
        const { tabs, clicked, send } = setup();
        tabs[1].url = tabs[0].url;
        const indicator = async tab => (await send({ type: 'affoEditorState' }, { tab })).open;
        assert.equal(await indicator(tabs[0]), false);
        await clicked(tabs[0]);
        await send({ type: 'affoReturnToSource' }, { tab: tabs[2] });
        assert.equal(await indicator(tabs[0]), true);
        assert.equal(await indicator(tabs[1]), false);
        await send({ type: 'affoReturnToSource', close: true }, { tab: tabs[2] });
        assert.equal(await indicator(tabs[0]), false);
    });

    it('keeps the last edited comparison when a different editor saves another mode', async () => {
        const { tabs, clicked, storage, send } = setup();
        await clicked(tabs[0]);
        await clicked(tabs[1]);
        const save = (tab, mode, state) => send({ type: 'affoSaveEditorMode', mode, state }, { tab });
        await save(tabs[2], 'faceoff', { topFont: { fontName: 'Lora' } });
        await save(tabs[3], 'faceoff', { topFont: { fontName: 'Andika' } });
        await save(tabs[2], 'body-contact', { bodyFont: { fontName: 'Georgia' } });
        await save(tabs[0], 'faceoff', {});
        assert.equal(storage.data.affoUIState.faceoff.topFont.fontName, 'Andika');
        assert.equal(storage.data.affoUIState['body-contact'].bodyFont.fontName, 'Georgia');
    });
});

describe('background WhatFont Face-off draft', () => {
    it('checks binary axes without merging CSS ranges or creating a Face-off draft', async () => {
        const variable = buildVariableTestFont();
        const fixed = variable.slice(0);
        Buffer.from(fixed).write('test', 12, 'ascii');
        for (const [data, expected] of [[variable, ['wght', 'opsz']], [fixed, []], [variable.slice(0, 30), null]]) {
            const { context, storage } = loadBackground({}, {
                fetch: async () => ({ ok: true, arrayBuffer: async () => data })
            });
            const result = await context.self.affoHandleRuntimeMessage({
                type: 'affoInspectPageFontAxes',
                fontName: 'Probe',
                fontFaceRules: [{
                    cssText: '@font-face { font-family: Probe; src: url("https://example.com/test.ttf"); font-stretch: 75% 125%; }',
                    baseUrl: 'https://example.com/'
                }]
            }, {});
            assert.equal(result.success, expected !== null);
            if (expected) assert.deepEqual(Array.from(result.axes), expected);
            if (data === variable) assert.deepEqual(Array.from(result.weightRange), [100, 1000]);
            else assert.equal(result.weightRange, undefined);
            assert.equal(storage.data.affoFaceoffPageFontDraft, undefined);
        }
    });

    it('follows stylesheet imports to find a reusable page font', async () => {
        const fetchedUrls = [];
        const { context, storage } = loadBackground({}, {
            fetch: async url => {
                fetchedUrls.push(url);
                const css = url === 'https://example.com/theme.css'
                    ? '@import url("https://fonts.googleapis.com/css2?family=Libre+Caslon+Text"); .article { font-family: "Libre Caslon Text"; }'
                    : '@font-face { font-family: "Libre Caslon Text"; src: local("Arial"); font-weight: 400; }';
                return {
                    ok: true,
                    status: 200,
                    text: async () => css,
                    arrayBuffer: async () => new ArrayBuffer(0)
                };
            }
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoPrepareFaceoffPageFont',
            fontName: 'Libre Caslon Text',
            fontWeight: 400,
            fontStyle: 'normal',
            variableAxes: {},
            fontFaceRules: [],
            stylesheetUrls: ['https://example.com/theme.css'],
            pageUrl: 'https://example.com/article'
        }, {
            tab: { id: 123, url: 'https://example.com/article' }
        });

        assert.equal(result.success, true);
        assert.deepEqual(fetchedUrls, [
            'https://example.com/theme.css',
            'https://fonts.googleapis.com/css2?family=Libre+Caslon+Text'
        ]);
        assert.match(storage.data.affoFaceoffPageFontDraft.config.fontFaceRule, /Libre Caslon Text/);
    });

    it('sets the top font size and line height for the one-shot Face-off', async () => {
        const { context, storage } = loadBackground();

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoPrepareFaceoffPageFont',
            fontName: 'Detected Font',
            fontWeight: 400,
            fontStyle: 'normal',
            variableAxes: {},
            fontFaceRules: [{
                cssText: '@font-face { font-family: "Detected Font"; src: local("Arial"); font-weight: 400; }',
                baseUrl: 'https://example.com/styles.css'
            }],
            stylesheetUrls: [],
            pageUrl: 'https://example.com/article'
        }, {
            tab: { id: 123, url: 'https://example.com/article' }
        });

        assert.equal(result.success, true);
        assert.equal(storage.data.affoFaceoffPageFontDraft.config.fontSize, 17);
        assert.equal(storage.data.affoFaceoffPageFontDraft.config.lineHeight, 1.45);
    });

    it('prepares Adobe fonts loaded dynamically without a stylesheet font-face rule', async () => {
        const fontData = buildVariableTestFont();
        const resourceUrl = 'https://use.typekit.net/pf/tk/jyts/n5/m?unicode=abc&token=secret';
        const fetchedUrls = [];
        const { context, storage } = loadBackground({}, {
            fetch: async url => {
                fetchedUrls.push(url);
                return {
                    ok: true,
                    status: 200,
                    text: async () => '',
                    arrayBuffer: async () => fontData
                };
            }
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoPrepareFaceoffPageFont',
            fontName: 'jyts-n5',
            fontWeight: 500,
            fontStyle: 'normal',
            variableAxes: {},
            fontFaceRules: [],
            stylesheetUrls: [],
            fontResourceUrls: [resourceUrl],
            pageUrl: 'https://fonts.adobe.com/fonts/macha'
        }, {
            tab: { id: 123, url: 'https://fonts.adobe.com/fonts/macha' }
        });

        assert.equal(result.success, true);
        assert.deepEqual(fetchedUrls, [resourceUrl]);
        assert.match(storage.data.affoFaceoffPageFontDraft.config.fontFaceRule, /font-family: "jyts-n5"/);
        assert.match(storage.data.affoFaceoffPageFontDraft.config.fontFaceRule, /data:font\/ttf;base64/);
        assert.equal(storage.data.affoFaceoffPageFontDraft.config.fontWeight, 500);
    });

    it('prepares fonts captured from the page FontFace constructor', async () => {
        const fontData = buildVariableTestFont();
        const resourceUrl = 'https://partners.rebelmouse.com/IEEE/IvarCompleteWeb/IvarText-Regular.woff2';
        const fetchedUrls = [];
        const { context, storage } = loadBackground({}, {
            fetch: async url => {
                fetchedUrls.push(url);
                return {
                    ok: true,
                    status: 200,
                    text: async () => '',
                    arrayBuffer: async () => fontData
                };
            }
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoPrepareFaceoffPageFont',
            fontName: 'IvarText',
            fontWeight: 400,
            fontStyle: 'normal',
            variableAxes: {},
            fontFaceRules: [],
            capturedFontFaces: [{
                family: 'IvarText',
                source: `url("${resourceUrl}")`,
                baseUrl: 'https://spectrum.ieee.org/arctic-iceberg-drones',
                descriptors: { weight: '400', style: 'normal', display: 'swap' }
            }],
            stylesheetUrls: [],
            pageUrl: 'https://spectrum.ieee.org/arctic-iceberg-drones'
        }, {
            tab: { id: 123, url: 'https://spectrum.ieee.org/arctic-iceberg-drones' }
        });

        assert.equal(result.success, true);
        assert.deepEqual(fetchedUrls, [resourceUrl]);
        assert.match(storage.data.affoFaceoffPageFontDraft.config.fontFaceRule, /font-family: "IvarText"/);
        assert.match(storage.data.affoFaceoffPageFontDraft.config.fontFaceRule, /data:font\/ttf;base64/);
    });

    it('discovers custom axes from a selected binary and supplements missing width from CSS', async () => {
        const { context } = loadBackground({}, {
            fetch: async () => ({ ok: true, arrayBuffer: async () => buildVariableTestFont() })
        });
        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoCustomFontAxes',
            fontFaceRule: '@font-face { font-family: Test; src: url("https://example.com/test.ttf"); font-weight: 200 700; font-stretch: 80% 120%; }'
        }, {});
        assert.deepEqual(result.ranges, { wght: [100, 1000], opsz: [9, 100], wdth: [80, 120] });
        assert.equal(result.rule, undefined);
    });

    it('inspects embedded sources in order, keeps independent faces and leaves malformed fonts retryable', async () => {
        let downloads = 0;
        const { context } = loadBackground({}, {
            fetch: async () => { downloads++; throw new Error('unexpected remote request'); }
        });
        const inspect = fontFaceRule => context.self.affoHandleRuntimeMessage({
            type: 'affoCustomFontAxes', fontFaceRule
        }, {});
        const data = bytes => 'url("data:font/ttf;base64,' + Buffer.from(bytes).toString('base64') + '")';
        const broken = 'url("data:font/woff2;base64,!bad!")';
        const invalid = await inspect(`@font-face { src: ${broken}; font-weight: 200 700; }`);
        assert.equal(invalid.incomplete, true);
        assert.deepEqual(invalid.ranges.wght, [200, 700]);
        const result = await inspect(`
            @font-face { src: ${data(buildVariableTestFont())}; }
            @font-face { font-style: italic; src: ${broken}, ${data(buildNamedTestFont())}, url("https://example.com/fallback.ttf"); }`);
        assert.ok(!result.incomplete);
        assert.deepEqual(result.ranges.opsz, [9, 100]);
        assert.equal(result.instances[0].fontStyle, 'italic');
        assert.equal(downloads, 0);
    });

    it('merges distinct faces and deduplicates repeated sources and instances', async () => {
        const requests = [];
        const { context } = loadBackground({}, {
            fetch: async url => {
                requests.push(url);
                return { ok: true, arrayBuffer: async () => buildNamedTestFont() };
            }
        });
        const family = await context.self.affoHandleRuntimeMessage({
            type: 'affoCustomFontAxes',
            fontFaceRule: `
                @font-face { src: url("https://example.com/a.ttf"); font-stretch: 75% 100%; }
                @font-face { src: url("https://example.com/b.ttf"); font-style: italic; font-stretch: 90% 150%; }
                @font-face { src: url("https://example.com/a.ttf"); font-style: oblique 0deg 12deg; }`
        }, {});
        assert.deepEqual(requests.sort(), ['https://example.com/a.ttf', 'https://example.com/b.ttf']);
        assert.deepEqual(family.ranges.wdth, [75, 150]);
        assert.deepEqual(family.ranges.slnt, [-12, 0]);
        assert.equal(family.instances.length, 2);
        assert.equal(family.instances[1].fontStyle, 'italic');
    });

    it('retains computed axes proven by the downloaded font fvar table', async () => {
        const fontData = buildVariableTestFont();
        const { context, storage } = loadBackground({}, {
            fetch: async () => ({
                ok: true,
                arrayBuffer: async () => fontData
            })
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoPrepareFaceoffPageFont',
            fontName: 'Austin News',
            fontWeight: 700,
            fontStyle: 'normal',
            variableAxes: { opsz: 9, wght: 300 },
            fontFaceRules: [{
                cssText: '@font-face { font-family: "Austin News"; src: url("https://example.com/austin.woff2"); font-weight: 300; }',
                baseUrl: 'https://example.com/styles.css'
            }],
            stylesheetUrls: [],
            pageUrl: 'https://example.com/article'
        }, {
            tab: { id: 123, url: 'https://example.com/article' }
        });

        assert.equal(result.success, true);
        assert.equal(storage.data.affoFaceoffPageFontDraft.config.fontWeight, 700);
        assert.deepEqual(storage.data.affoFaceoffPageFontDraft.config.variableAxes, {
            wght: 300,
            opsz: 9
        });
        assert.deepEqual(storage.data.affoFaceoffPageFontDraft.fontDefinition, {
            axes: ['wght', 'opsz'],
            defaults: { wght: 300, opsz: 100 },
            ranges: { wght: [100, 1000], opsz: [9, 100] }
        });
    });
});

describe('Line Change Quick Pick', () => {
    const sender = { tab: { id: 7, url: 'https://example.com/wiki/article' } };
    const domain = { body: { fontName: 'Parent font' } };
    const favorite = { fontName: 'Georgia', fontSource: 'local', fontSizeScale: 120, letterSpacing: 0 };

    for (const [name, selection, target] of [
        ['favorite', { fontConfig: { ...favorite, fontSize: 16 } }, favorite],
        ['pool', { pool: 'sans' }, { kind: 'sroulette', pool: 'sans' }],
    ]) {
        it(`uses the predominant family and stores the ${name} in the resolved directory`, async () => {
            const { context, storage } = loadBackground({ affoApplyMap: {
                'example.com': domain, 'example.com/wiki/': {},
            } });
            context.browser.tabs.sendMessage = async (id, message) => {
                assert.equal(id, sender.tab.id);
                assert.deepEqual(clone(message), { type: 'affoLineChange', action: 'list' });
                return { families: ['Arial', 'Spectral'], preferredFamily: 'Spectral' };
            };
            const result = await context.self.affoHandleRuntimeMessage({
                type: 'quickApplyLineChangeFavorite', ...selection,
            }, sender);
            assert.equal(result.success, true, result.error);
            assert.deepEqual(storage.data.affoApplyMap, {
                'example.com': domain,
                'example.com/wiki/': { lineChange: [{ source: 'Spectral', target }] },
            });
        });
    }

    it('clears conflicting saved modes in the resolved scope when applying Line Change', async () => {
        const map = {
            'example.com': domain,
            'example.com/wiki/': {
                body: { fontName: 'Old body' }, serif: { fontName: 'Old serif' },
                sans: { fontName: 'Old sans' }, mono: { fontName: 'Old mono' },
                sroulette: { serif: { pool: 'serif' } }, custom: true
            },
        };
        const { context, storage } = loadBackground({ affoApplyMap: map });
        context.browser.tabs.sendMessage = async () => ({ preferredFamily: 'Arial' });
        const result = await context.self.affoHandleRuntimeMessage({
            type: 'quickApplyLineChangeFavorite', fontConfig: favorite,
        }, sender);
        assert.equal(result.success, true, result.error);
        assert.deepEqual(storage.data.affoApplyMap, {
            'example.com': domain,
            'example.com/wiki/': {
                lineChange: [{ source: 'Arial', target: favorite }],
                custom: true
            },
        });
    });
});

describe('background quick-pick Sroulette', () => {
    it('resolves Quick Pick and action titles from the longest directory scope', async () => {
        const { context, storage } = loadBackground({ affoApplyMap: {
            'example.com': { body: { fontName: 'Domain' } },
            'example.com/wiki/': {},
            'example.com/wiki/admin/': { body: { fontName: 'Admin' } }
        } });
        const sender = { tab: { id: 7, url: 'https://example.com/wiki/article' } };
        const result = await context.self.affoHandleRuntimeMessage({ type: 'quickApplySroulette', origin: 'example.com', position: 'serif', pool: 'sans' }, sender);
        assert.equal(result.success, true);
        assert.deepEqual(storage.data.affoApplyMap['example.com/wiki/'], { sroulette: { serif: { pool: 'sans' } } });
        assert.equal(storage.data.affoApplyMap['example.com'].body.fontName, 'Domain');
        assert.equal(context.self.affoGetBrowserActionTitleForTab({ url: 'https://example.com/wiki/admin/users' }, storage.data.affoApplyMap), 'AFFO - B: Admin');
    });

    it('removes popup CSS on directory change after the background restarts', async () => {
        const first = loadBackground();
        const result = await first.context.self.affoHandleRuntimeMessage({ type: 'affoInsertPageCss', tabId: 7, css: 'p {color:red}' }, { tab: { id: 99, url: 'moz-extension://test/popup.html' } });
        assert.equal(result.success, true);
        assert.equal(first.cssOps[0].tabId, 7, 'Use source tab rather than Android popup tab');
        const restarted = loadBackground();
        await restarted.context.browser.storage.session.set(await first.context.browser.storage.session.get(null));
        const cleared = await restarted.context.self.affoHandleRuntimeMessage({ type: 'affoClearPageCss' }, { tab: { id: 7 } });
        assert.equal(cleared.success, true);
        assert.deepEqual(restarted.cssOps, [{ op: 'removeCSS', tabId: 7, details: { css: 'p {color:red}', origin: 'USER' } }]);
        assert.deepEqual(await restarted.context.browser.storage.session.get(null), {});
    });

    it('stores synced Sroulette intent without a resolved font', async () => {
        const { context, storage } = loadBackground({
            affoApplyMap: {
                'example.com': {
                    serif: { fontName: 'Old Serif' },
                    mono: { fontName: 'Mono' }
                }
            }
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'quickApplySroulette',
            origin: 'example.com',
            position: 'serif',
            pool: 'sans'
        }, { tab: { id: 123 } });

        assert.equal(result.success, true);
        assert.deepEqual(storage.data.affoApplyMap['example.com'].sroulette, {
            serif: { pool: 'sans' }
        });
        assert.equal(storage.data.affoApplyMap['example.com'].serif, undefined);
        assert.deepEqual(storage.data.affoApplyMap['example.com'].mono, { fontName: 'Mono' });
    });

    it('supports body Sroulette intent without storing a resolved font', async () => {
        const { context, storage } = loadBackground({
            affoApplyMap: {
                'example.com': {
                    body: { fontName: 'Old Body' }
                }
            }
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'quickApplySroulette',
            origin: 'example.com',
            position: 'body',
            pool: 'serif'
        }, { tab: { id: 123 } });

        assert.equal(result.success, true);
        assert.deepEqual(storage.data.affoApplyMap['example.com'].sroulette, {
            body: { pool: 'serif' }
        });
        assert.equal(storage.data.affoApplyMap['example.com'].body, undefined);
    });

    it('clears Sroulette intent for a target when a normal favorite is quick-applied', async () => {
        const { context, storage } = loadBackground({
            affoApplyMap: {
                'example.com': {
                    sroulette: {
                        sans: { pool: 'serif' }
                    }
                }
            },
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'quickApplyFavorite',
            origin: 'example.com',
            position: 'sans',
            fontConfig: {
                fontName: 'Inter',
                fontSize: 18,
                variableAxes: { wght: 500 }
            }
        }, { tab: { id: 123 } });

        assert.equal(result.success, true);
        assert.deepEqual(storage.data.affoApplyMap['example.com'].sans, {
            fontName: 'Inter',
            fontSize: 18,
            variableAxes: { wght: 500 }
        });
        assert.equal(storage.data.affoApplyMap['example.com'].sroulette, undefined);
    });

    it('preserves local font source when a local favorite is quick-applied', async () => {
        const { context, storage } = loadBackground({
            affoApplyMap: {},
        });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'quickApplyFavorite',
            origin: 'example.com',
            position: 'serif',
            fontConfig: {
                fontName: 'Iowan Old Style',
                fontSource: 'local'
            }
        }, { tab: { id: 123 } });

        assert.equal(result.success, true);
        assert.deepEqual(storage.data.affoApplyMap['example.com'].serif, {
            fontName: 'Iowan Old Style',
            fontSource: 'local'
        });
    });

    it('injects resolved Sroulette CSS as tracked extension CSS', async () => {
        const { context, cssOps } = loadBackground();

        const firstResult = await context.self.affoHandleRuntimeMessage({
            type: 'affoInsertSrouletteCss',
            fontType: 'mono',
            css: '.first { font-family: Lora; }'
        }, { tab: { id: 123 } });

        const secondResult = await context.self.affoHandleRuntimeMessage({
            type: 'affoInsertSrouletteCss',
            fontType: 'mono',
            css: '.second { font-family: Lora; }'
        }, { tab: { id: 123 } });

        assert.equal(firstResult.success, true);
        assert.equal(secondResult.success, true);
        assert.deepEqual(cssOps, [
            {
                op: 'insertCSS',
                tabId: 123,
                details: { css: '.first { font-family: Lora; }', origin: 'AUTHOR' }
            },
            {
                op: 'insertCSS',
                tabId: 123,
                details: { css: '.first { font-family: Lora; }', origin: 'USER' }
            },
            {
                op: 'removeCSS',
                tabId: 123,
                details: { css: '.first { font-family: Lora; }', origin: 'AUTHOR' }
            },
            {
                op: 'removeCSS',
                tabId: 123,
                details: { css: '.first { font-family: Lora; }', origin: 'USER' }
            },
            {
                op: 'insertCSS',
                tabId: 123,
                details: { css: '.second { font-family: Lora; }', origin: 'AUTHOR' }
            },
            {
                op: 'insertCSS',
                tabId: 123,
                details: { css: '.second { font-family: Lora; }', origin: 'USER' }
            }
        ]);
    });

    it('removes tracked Sroulette CSS when requested', async () => {
        const { context, cssOps } = loadBackground();

        await context.self.affoHandleRuntimeMessage({
            type: 'affoInsertSrouletteCss',
            fontType: 'mono',
            css: '.mono { font-family: Lora; }'
        }, { tab: { id: 123 } });

        const result = await context.self.affoHandleRuntimeMessage({
            type: 'affoRemoveSrouletteCss',
            fontTypes: ['mono']
        }, { tab: { id: 123 } });

        assert.equal(result.success, true);
        assert.deepEqual(cssOps, [
            {
                op: 'insertCSS',
                tabId: 123,
                details: { css: '.mono { font-family: Lora; }', origin: 'AUTHOR' }
            },
            {
                op: 'insertCSS',
                tabId: 123,
                details: { css: '.mono { font-family: Lora; }', origin: 'USER' }
            },
            {
                op: 'removeCSS',
                tabId: 123,
                details: { css: '.mono { font-family: Lora; }', origin: 'AUTHOR' }
            },
            {
                op: 'removeCSS',
                tabId: 123,
                details: { css: '.mono { font-family: Lora; }', origin: 'USER' }
            }
        ]);
    });

    it('sets the browser action title from the active tab domain settings', async () => {
        const { context, titleOps } = loadBackground({
            affoApplyMap: {
                'example.com': {
                    body: { fontName: 'Merriweather' }
                }
            }
        }, {
            tabs: [
                { id: 7, active: true, url: 'https://example.com/story' }
            ]
        });

        await new Promise(resolve => setTimeout(resolve, 0));
        titleOps.length = 0;
        const updated = await context.self.affoUpdateBrowserActionTitleForActiveTabs();

        assert.equal(updated, true);
        assert.deepEqual(titleOps, [
            { tabId: 7, title: 'AFFO - B: Merriweather' }
        ]);
    });
});


describe('MV3 request blocking', () => {
    it('keeps Firefox blocking webRequest and installs Chromium DNR rules', async () => {
        let listener;
        const firefox = loadBackground({ affoBlockJavaScriptDomains: ['blocked.example'] }, {
            requestApis: { webRequest: { onHeadersReceived: { addListener(fn, filter, flags) {
                listener = fn;
                assert.ok(flags.includes('blocking'));
                assert.deepEqual(clone(filter.types), ['main_frame']);
            } } } }
        });
        assert.equal(typeof listener, 'function');
        const response = await listener({url:'https://blocked.example/article',responseHeaders:[]});
        assert.equal(response.responseHeaders[0].value, "script-src 'none'");
        assert.deepEqual(clone(await listener({url:'https://allowed.example/'})), {});
        assert.ok(firefox.context);
        const updates = [];
        loadBackground({ affoBlockJavaScriptDomains: ['blocked.example'] }, {
            permissions: ['declarativeNetRequestWithHostAccess'],
            requestApis: { declarativeNetRequest: { async updateDynamicRules(rules) { updates.push(clone(rules)); } } }
        });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(updates.length, 1);
        assert.deepEqual(updates[0].addRules[0].condition.requestDomains, ['blocked.example']);
        assert.equal(updates[0].addRules[0].action.responseHeaders[0].value, "script-src 'none'");
    });
});

it('limits inspections to two and drops queued and in-flight work on disconnect', async () => {
    let connect;
    const started = [];
    const replies = [];
    let bothReceived;
    const finished = new Promise(resolve => { bothReceived = resolve; });
    const pending = [];
    loadBackground({}, {
        onConnect(listener) { connect = listener; },
        fetch(url, { signal }) {
            started.push(url);
            return new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason));
                pending.push(() => resolve({ ok: true, arrayBuffer: async () => buildVariableTestFont() }));
            });
        }
    });
    const urls = [0, 1, 2, 3].map(id => 'https://example.com/' + id + '.ttf');
    const disconnect = urls.map((url, id) => {
        let send, close;
        connect({
            name: 'affo-inspection',
            onMessage: { addListener(fn) { send = fn; } },
            onDisconnect: { addListener(fn) { close = fn; } },
            postMessage(message) {
                replies.push([id, message.result?.axes]);
                if (replies.length === 2) bothReceived();
            }
        });
        send({ type: 'affoCustomFontAxes', fontFaceRule: `@font-face { src: url("${url}"); }` });
        return close;
    });
    const tick = () => new Promise(resolve => setImmediate(resolve));
    await tick();
    assert.deepEqual(started, urls.slice(0, 2));
    disconnect[2]();
    disconnect[0]();
    await tick();
    assert.deepEqual(started, [urls[0], urls[1], urls[3]]);
    pending.forEach(finish => finish());
    await finished;
    assert.deepEqual(replies.map(([id]) => id).sort(), [1, 3]);
    assert.ok(replies.every(([, axes]) => axes.includes('wght')));
});

it('shares parsed bytes across embedded and remote aliases while keeping CSS separate', async () => {
    const bytes = buildNamedTestFont();
    const { context } = loadBackground({}, {
        fetch: async () => ({ ok: true, arrayBuffer: async () => bytes })
    });
    let parses = 0;
    context.AFFOPageFontUtils = {
        ...AFFOPageFontUtils,
        buildFontBinaryAxisDefinition(data) {
            parses++;
            return AFFOPageFontUtils.buildFontBinaryAxisDefinition(data);
        }
    };
    const inspect = (name, source, extra) => context.self.affoHandleRuntimeMessage({
        type: 'affoCustomFontAxes',
        fontFaceRule: `@font-face { font-family: "${name}"; src: url("${source}"); ${extra} }`
    }, {});
    const [first, second] = await Promise.all([
        inspect('First', 'data:font/ttf;base64,' + Buffer.from(bytes).toString('base64'), 'font-style: italic;'),
        inspect('Second', 'https://example.com/file.ttf', 'font-stretch: 80% 120%;')
    ]);
    assert.equal(parses, 1);
    assert.equal(first.instances[0].fontStyle, 'italic');
    assert.equal(second.instances[0].fontStyle, undefined);
    assert.equal(first.ranges.wdth, undefined);
    assert.deepEqual(second.ranges.wdth, [80, 120]);
    await inspect('Third', 'data:font/ttf;base64,' + Buffer.from(buildVariableTestFont()).toString('base64'), '');
    assert.equal(parses, 2);
});

it('paces scans by byte volume and elapsed work, resetting after idle time', () => {
    const { context } = loadBackground();
    const pause = context.scanPauseMs;
    assert.equal(pause(0, 1, 600000), 0);
    assert.equal(pause(2, 3, 600000), 5);
    assert.equal(pause(4, 12, 1), 0);
    assert.equal(pause(80, 88, 1), 0);
    assert.equal(pause(88, 96, 1), 4);
    assert.equal(pause(96, 200, 1), 24);
});

it('scans in batches, transfers only owned buffers and verifies cloned worker results', async () => {
    const remote = buildVariableTestFont();
    const { context } = loadBackground({}, {
        fetch: async () => ({ ok: true, arrayBuffer: async () => remote })
    });
    const transfers = [];
    let stopped = 0;
    context.Worker = class {
        postMessage(data, transfer) {
            transfers.push(transfer.length);
            const copy = globalThis.structuredClone(data, { transfer });
            AFFOPageFontUtils.buildFontBinaryAxisDefinition(copy).then(result => {
                this.onmessage({ data: AFFOPageFontUtils.hasVerifiedAxes(result) ? globalThis.structuredClone(result) : null });
            });
        }
        terminate() { stopped++; }
    };
    const writes = [];
    const embedded = 'data:font/ttf;base64,' + Buffer.from(buildNamedTestFont()).toString('base64');
    context.AFFOFontCatalog = {
        lookup(name) {
            const url = name === 'remote' ? 'https://example.com/font.ttf' : embedded;
            return { rule: `@font-face { font-family: "${name}"; src: url("${url}"); }`, hash: name };
        },
        saveBatch(records) { writes.push(records.length); }
    };
    const names = [...Array.from({ length: 9 }, (_, i) => 'alias' + i), 'remote'];
    const progress = [];
    const result = await context.scanCustomFonts(names, new globalThis.AbortController().signal, event => progress.push(event));
    assert.equal(result.incomplete, 0);
    assert.deepEqual(transfers, [1, 0]);
    assert.ok(remote.byteLength > 0);
    assert.deepEqual(writes, [8, 2]);
    assert.equal(progress.filter(event => event.file).length, 10);
    assert.equal(progress[1].fontName, 'alias0');
    assert.equal(progress[1].metadata, undefined);
    assert.equal(stopped, 1);
    assert.equal(AFFOPageFontUtils.hasVerifiedAxes(AFFOPageFontUtils.fromWorkerResult(null)), false);
});

it('terminates an active scan worker on disconnect without saving a partial family', async () => {
    const { context } = loadBackground();
    const controller = new globalThis.AbortController();
    let stopped = 0;
    context.Worker = class {
        postMessage() { controller.abort(); }
        terminate() { stopped++; }
    };
    context.AFFOFontCatalog = {
        lookup() {
            const data = Buffer.from(buildNamedTestFont()).toString('base64');
            return { rule: `@font-face { src: url("data:font/ttf;base64,${data}"); }` };
        },
        saveBatch() { assert.fail('partial family saved'); }
    };
    await assert.rejects(context.scanCustomFonts(['a'], controller.signal, () => {}), { name: 'AbortError' });
    assert.equal(stopped, 1);
});

it('reports failed alternatives only once with specific reasons and no raw exception text', async () => {
    const { context } = loadBackground({}, {
        fetch: async url => {
            if (url.endsWith('timeout')) throw Object.assign(new Error('private details'), { name: 'AbortError' });
            if (url.endsWith('network')) throw new Error('private details');
            if (url.endsWith('invalid')) return { ok: true, arrayBuffer: async () => Buffer.from('not a font') };
            return { ok: true, arrayBuffer: async () => Buffer.from('wOF2broken') };
        }
    });
    const urls = ['timeout', 'network', 'invalid', 'broken'].map(path => 'url("https://example.org/' + path + '")');
    const rule = `@font-face {font-weight: 200 750; font-style: italic; src: ${urls.join(', ')};}`;
    context.AFFOFontCatalog = {
        lookup() { return { rule: rule + rule }; },
        saveBatch() { assert.fail('unverified family was saved'); }
    };
    const events = [];
    const result = await context.scanCustomFonts(['Test'], new globalThis.AbortController().signal, e => events.push(e));
    assert.equal(result.incomplete, 1);
    assert.equal(events.length, 2);
    assert.deepEqual(Array.from(events[1].failures, f => f.reason),
        ['Timeout', 'Download failed', 'Invalid font', 'Unreadable font tables']);
    assert.ok(events[1].failures.every(f => f.face === '200 750 italic'));
    assert.doesNotMatch(JSON.stringify(events), /private details/);
});
