const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');

function createWalker(roots = [[0, 1, 2]]) {
    const listeners = new Map();
    const timers = new Map();
    const marked = [];
    let nextTimer = 0;
    let now = 0;
    let scans = 0;
    const context = vm.createContext({
        window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
        document: {
            body: {},
            addEventListener: (name, callback) => listeners.set(name, callback),
            createTreeWalker(root) {
                scans++;
                let index = 0;
                return { nextNode: () => index < root.length ? { tagName: 'P', index: root[index++] } : null };
            },
        },
        NodeFilter: { SHOW_ELEMENT: 1 },
        currentOrigin: 'example.com',
        console,
        performance: { now: () => now },
        getAffoNow: () => { now += 10; return now; },
        setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer; },
        clearTimeout: id => timers.delete(id),
        WALKER_YIELD_BUDGET_MS: 8,
        elementWalkerCompleted: {},
        elementWalkerInFlight: {},
        usesHybridInlineTmiSelectors: () => false,
        resetFixedPositionUiCache() {},
        getElementWalkerRoots: () => roots,
        isTmiPrunedSubtreeRoot: () => false,
        isInsideChatGptContent: () => true,
        elementMayOwnTmiText: () => true,
        markElementForTypes(element, style, types, counts, writes) {
            writes.push(() => marked.push(element.index));
            Object.keys(types).forEach(type => { counts[type]++; });
        },
        scheduleElementWalkerRechecks() {},
        reapplyActiveFontSizeScales() {},
        debugLog() {},
    });
    // Execute the real scheduler, walker, and popup event bridge with page timers
    // deliberately suspended, matching the Firefox Android source-tab condition.
    const scheduler = source.slice(source.indexOf('  var pendingElementWalkerChunks ='), source.indexOf('  function getElementWalkerRoots()'));
    const walker = source.slice(source.indexOf('  function runElementWalkerAll('), source.indexOf('  function resetWalkerStateForEntry('));
    const bridge = source.slice(source.indexOf('  window.__affoWalkerDone ='), source.indexOf('  // Stable font-swap bridge'));
    vm.runInContext(scheduler + walker + bridge, context);
    return {
        context, timers, marked,
        get scans() { return scans; },
        dispatch: (name, fontType) => listeners.get(name)({ detail: { fontType } }),
    };
}

describe('popup TMI walker bridge', () => {
    it('rescans text parsed after a synchronous startup walk', async () => {
        const root = [];
        const harness = createWalker([root]);
        const c = harness.context;
        await c.runElementWalkerAll(['sans']);
        assert.equal(c.elementWalkerInFlight.sans, undefined);
        root.push(1);
        c.elementWalkerCompleted.sans = false;
        const completion = c.runElementWalkerAll(['sans']);
        harness.dispatch('affo-continue-walker', 'sans');
        await completion;
        assert.deepEqual(harness.marked, [1]);
    });
    it('continues across multiple content roots in the same scan', async () => {
        const harness = createWalker([[0], [], [1, 2]]);
        const completion = harness.context.runElementWalkerAll(['sans']);
        for (let index = 0; index < 3; index++) harness.dispatch('affo-continue-walker', 'sans');
        await completion;
        assert.deepEqual(harness.marked, [0, 1, 2]);
        assert.equal(harness.scans, 3);
        assert.equal(harness.context.pendingElementWalkerChunks.sans, undefined);
    });
    it('skips computed-style reads outside main content while preserving chunk progress', async () => {
        const harness = createWalker();
        const reads = [];
        harness.context.isInsideChatGptContent = element => element.index === 2;
        harness.context.window.getComputedStyle = element => {
            reads.push(element.index);
            return { display: 'block', visibility: 'visible' };
        };
        const completion = harness.context.runElementWalkerAll(['sans']);
        for (let index = 0; index < 3; index++) harness.dispatch('affo-continue-walker', 'sans');
        await completion;
        assert.deepEqual(reads, [2]);
        assert.deepEqual(harness.marked, [2]);
    });
    it('finishes a chunked scan through popup polls when source-tab timers never fire', async () => {
        const harness = createWalker();
        harness.dispatch('affo-run-walker', 'serif');
        const completion = harness.context.elementWalkerInFlight.serif;
        assert.deepEqual(harness.marked, [0]);
        const staleTimer = harness.timers.values().next().value;

        for (let index = 0; index < 3; index++) {
            harness.dispatch('affo-continue-walker', 'serif');
        }
        await completion;
        assert.deepEqual(harness.marked, [0, 1, 2]);
        assert.equal(harness.context.window.__affoWalkerDone.serif.done, true);
        assert.equal(harness.timers.size, 0);
        staleTimer();
        assert.deepEqual(harness.marked, [0, 1, 2], 'Returning to the tab must not rerun a consumed chunk');
    });

    it('reuses completed classification for repeated font swaps', async () => {
        const harness = createWalker();
        harness.context.elementWalkerCompleted.serif = true;
        for (let index = 0; index < 4; index++) {
            harness.dispatch('affo-run-walker', 'serif');
            await Promise.resolve();
            assert.equal(harness.context.window.__affoWalkerDone.serif.done, true);
        }
        assert.equal(harness.scans, 0);
        assert.equal(harness.timers.size, 0);
    });

    it('shares a pending scan and allows either TMI panel to advance it', async () => {
        const harness = createWalker();
        const completion = harness.context.runElementWalkerAll(['serif', 'sans']);
        harness.dispatch('affo-run-walker', 'sans');
        assert.equal(harness.scans, 1);
        harness.dispatch('affo-continue-walker', 'sans');
        harness.dispatch('affo-continue-walker', 'serif');
        harness.dispatch('affo-continue-walker', 'sans');
        await completion;
        assert.equal(harness.context.window.__affoWalkerDone.sans.count, 3);
        assert.equal(harness.timers.size, 0);
        assert.deepEqual(Object.keys(harness.context.pendingElementWalkerChunks), []);
    });

    it('still scans after navigation or other invalidation clears completion', async () => {
        const harness = createWalker();
        harness.context.elementWalkerCompleted.serif = true;
        harness.context.elementWalkerCompleted.serif = false;
        harness.dispatch('affo-run-walker', 'serif');
        const completion = harness.context.elementWalkerInFlight.serif;
        for (let index = 0; index < 3; index++) harness.dispatch('affo-continue-walker', 'serif');
        await completion;
        assert.equal(harness.scans, 1);
        assert.equal(harness.context.window.__affoWalkerDone.serif.count, 3);
    });

    it('continues normally through timers on an active page', async () => {
        const harness = createWalker();
        const completion = harness.context.runElementWalkerAll(['serif']);
        for (let index = 0; index < 3; index++) harness.timers.values().next().value();
        await completion;
        assert.deepEqual(harness.marked, [0, 1, 2]);
        assert.equal(harness.timers.size, 0);
    });
});

describe('Minerva startup', () => {
    for (const collapses of [true, false]) {
        it('styles the lead before waiting and resumes on ' + (collapses ? 'collapse' : 'timeout'), async () => {
            const h = createWalker();
            const c = h.context;
            let ready = false;
            let now = 0;
            let measured;
            c.currentOrigin = 'en.wikipedia.org';
            c.document.body.matches = () => true;
            c.document.querySelector = () => ready;
            c.getAffoNow = () => now;
            c.scheduleElementWalkerRechecks = (_, ms) => { measured = ms; };
            c.document.createTreeWalker = (_, _mask, filter) => {
                const nodes = [
                    { tagName: 'P', index: 0 },
                    { tagName: 'H2', index: 1, closest: () => true },
                    { tagName: 'P', index: 2, pruned: ready }
                ];
                return { nextNode() {
                    while (nodes.length) {
                        const node = nodes.shift();
                        if (filter.acceptNode(node) === 1) return node;
                    }
                    return null;
                } };
            };
            c.NodeFilter.FILTER_ACCEPT = 1;
            c.NodeFilter.FILTER_REJECT = 2;
            c.isTmiPrunedSubtreeRoot = node => node.pruned;
            const completion = c.runElementWalkerAll(['sans']);
            assert.deepEqual(h.marked, [0]);
            now = 100;
            h.dispatch('affo-continue-walker', 'sans');
            assert.deepEqual(h.marked, [0]);
            ready = collapses;
            now = collapses ? 200 : 1500;
            h.dispatch('affo-continue-walker', 'sans');
            assert.equal((await completion).sans, collapses ? 2 : 3);
            assert.equal(measured, 0, 'Ignore time waiting for the page');
            assert.equal(h.timers.size, 0);
            await c.runElementWalkerAll(['serif']);
            assert.equal(h.timers.size, 0, 'Wait at most once per document');
        });
    }
});

it('captures original boldness before writes and skips unchanged marker writes', () => {
    const context = vm.createContext({
        getElementFontType: node => node.type,
        isBoldFontWeightValue: weight => Number(weight) >= 700,
    });
    vm.runInContext(source.slice(source.indexOf('  function markElementForTypes('),
        source.indexOf('  // Scoped marker')), context);
    const attrs = new Map();
    const node = {
        type: 'sans',
        getAttribute: name => attrs.get(name) ?? null,
        setAttribute: (name, value) => attrs.set(name, value),
        removeAttribute: name => attrs.delete(name),
    };
    const writes = [];
    const counts = { sans: 0 };
    const style = { fontWeight: '700' };
    const classify = () => context.markElementForTypes(node, style, { sans: true }, counts, writes);
    classify();
    assert.equal(attrs.size, 0);
    style.fontWeight = '400';
    writes.shift()();
    assert.equal(attrs.get('data-affo-was-bold'), 'true');
    assert.equal(attrs.get('data-affo-original-font-type'), 'sans');
    classify();
    writes.shift()();
    assert.equal(attrs.has('data-affo-was-bold'), false);
    classify();
    assert.equal(writes.length, 0);
    assert.equal(counts.sans, 3);
    node.type = null;
    classify();
    writes.shift()();
    assert.equal(attrs.size, 0);
});
