const { setImmediate } = require('node:timers');
const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');
const startup = source.slice(source.indexOf('(async function'), source.indexOf('  var _isSubstack = null;')) +
    'globalThis.started = true; })();';

async function harness(data = {}, host = 'www.tomsguide.com', body = true) {
    const listeners = new Map();
    let mutation;
    let disconnected = false;
    const document = {
        body: body ? {} : null, head: {}, readyState: 'loading',
        addEventListener: (name, fn) => listeners.set(name, fn),
        removeEventListener: name => listeners.delete(name)
    };
    const context = vm.createContext({
        document, location: { hostname: host },
        AFFOStartup: { read: async () => data, readFonts: async () => ({}) },
        MutationObserver: class {
            constructor(fn) { mutation = fn; }
            observe() {}
            disconnect() { disconnected = true; }
        }
    });
    vm.runInContext(startup, context);
    const flush = () => new Promise(resolve => setImmediate(resolve));
    await flush();
    return { context, document, listeners, flush, mutate: () => mutation(), disconnected: () => disconnected };
}

it('early startup is the default; only exact after-parsing or Wait For It domains delay it', async () => {
    for (const [data, host, expected] of [
        [{}, 'www.tomsguide.com', true],
        [{}, 'x.com', true],
        [{}, 'www.thedeepview.com', true],
        [{}, 'tomsguide.com', true],
        [{ affoApplyAfterParsingDomains: [] }, 'www.tomsguide.com', true],
        [{ affoApplyAfterParsingDomains: ['example.com'] }, 'example.com', false],
        [{ affoApplyAfterParsingDomains: ['example.com'] }, 'www.example.com', true],
        [{ affoApplyEarlyDomains: [] }, 'example.com', true],
        [{ affoWaitForItDomains: ['www.tomsguide.com'] }, 'www.tomsguide.com', false]
    ]) {
        const h = await harness(data, host);
        assert.equal(!!h.context.started, expected);
        h.document.readyState = 'interactive';
        h.listeners.get('readystatechange')?.();
        await h.flush();
        assert.equal(h.context.started, true);
        assert.equal(h.listeners.size, 0);
        assert.equal(h.disconnected(), true);
    }
});

it('early startup waits for a body and disconnects its observer afterward', async () => {
    const h = await harness({}, 'www.tomsguide.com', false);
    assert.equal(h.context.started, undefined);
    h.document.body = {};
    h.mutate();
    await h.flush();
    assert.equal(h.context.started, true);
    assert.equal(h.disconnected(), true);
});

const sharedSource = fs.readFileSync(require.resolve('../src/content-startup.js'), 'utf8');
function sharedStartup(data = {}) {
    const reads = [];
    const listeners = new Set();
    const context = vm.createContext({
        location: new URL('https://example.org/articles/story'),
        AFFOScopeUtils: require('../src/scope-utils'),
        AFFOSroulette: require('../src/sroulette-utils'),
        browser: { storage: {
            local: { get: async keys => {
                reads.push([...keys]);
                return Object.fromEntries(keys.filter(key => key in data).map(key => [key, data[key]]));
            } },
            onChanged: {
                addListener: fn => listeners.add(fn),
                removeListener: fn => listeners.delete(fn)
            }
        } }
    });
    vm.runInContext(sharedSource, context);
    return { startup: context.AFFOStartup, reads, listeners };
}

it('shares a single map read and releases it without fetching favorites on ordinary pages', async () => {
    const { startup, reads, listeners } = sharedStartup();
    assert.equal(startup.read(), startup.readToolbar());
    assert.equal(startup.read(), startup.read());
    await startup.take(() => false);
    assert.equal(reads.length, 2);
    assert.ok(reads[0].includes('affoApplyMap'));
    assert.ok(!reads.flat().includes('affoFavorites'));
    assert.ok(!reads.flat().includes('affoCustomFontsCss'));
    assert.equal(listeners.size, 0);
    await startup.readToolbar();
    assert.equal(reads.length, 3);
    assert.ok(!reads[2].includes('affoKnownSerif'));
});

it('refreshes settings changed during parsing and resolves roulette in the current directory', async () => {
    const data = { affoFavorites: { Test: { fontName: 'Test' } } };
    const { startup, reads, listeners } = sharedStartup(data);
    await startup.read();
    data.affoApplyMap = { 'example.org/articles/': { sroulette: { body: { pool: 'serif' } } } };
    for (const listener of listeners) listener({ affoApplyMap: {} }, 'local');
    const result = await startup.take(() => false);
    assert.equal(result.affoFavorites.Test.fontName, 'Test');
    assert.equal(reads.filter(keys => keys.includes('affoApplyMap')).length, 2);
    assert.equal(reads.filter(keys => keys.includes('affoFavorites')).length, 1);
});

it('shares pending automatic Substack pools and discards stale favorites', async () => {
    const data = { affoSubstackRouletteLineChangeEnabled: false, affoFavorites: {} };
    const { startup, reads, listeners } = sharedStartup(data);
    const pools = startup.readPools();
    assert.equal(pools, startup.readPools());
    data.affoFavorites = { New: { fontName: 'New' } };
    for (const listener of listeners) listener({ affoFavorites: {} }, 'local');
    const result = await startup.take(() => true);
    assert.equal(result.affoFavorites.New.fontName, 'New');
    assert.equal(reads.filter(keys => keys.includes('affoFavorites')).length, 2);
});
