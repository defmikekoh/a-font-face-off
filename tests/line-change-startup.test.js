const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/content-line-change.js'), 'utf8');
const startup = source.slice(source.indexOf('    function* scanFreshContent('), source.indexOf('    function* scanSteps('));

function harness(hostname = 'en.wikipedia.org') {
    const paragraph = { closest: () => paragraph };
    const passes = [];
    const context = vm.createContext({
        isWikipedia: hostname.endsWith('.wikipedia.org'),
        document: {
            body: { matches: () => true },
            querySelector: selector => selector === '.mw-parser-output h2' || context.collapsed,
            elementFromPoint: () => paragraph,
        },
        now: 0, performance: { now: () => context.now },
        painted: new Map(), restoreStyles() {},
        window: { innerWidth: 360, innerHeight: 645 },
        waitedForMinerva: false, isChatGpt: false, startupQuietMs: 150,
        lastGlobalChange: -Infinity, pendingRoots: new Set(), canYield: true,
        *scanSteps(options) {
            passes.push(options.firstBatch ? 'lead' : 'main');
            return false;
        }
    });
    vm.runInContext(startup, context);
    return { context, passes, scan: () => context.scanFreshContent(null) };
}

test('Line Change styles the lead and absorbs Minerva setup before scanning the page', () => {
    const { context, passes, scan } = harness();
    const job = scan();
    assert.ok(job.next().value > 0);
    assert.deepEqual(passes, ['lead']);
    context.now = 500;
    context.collapsed = true;
    context.pendingRoots = null;
    context.lastGlobalChange = 480;
    assert.equal(job.next().done, false);
    context.now = 650;
    assert.equal(job.next().done, true);
    assert.equal(context.pendingRoots.size, 0);
    assert.deepEqual(passes, ['lead', 'lead', 'main']);
});

test('a missing Minerva script can delay the main pass only once and for a bounded time', () => {
    const { context, scan, passes } = harness();
    const job = scan();
    assert.equal(job.next().done, false);
    context.now = 1500;
    assert.equal(job.next().done, true);
    assert.equal(scan().next().done, true);
    assert.deepEqual(passes, ['lead', 'main', 'lead', 'main']);
});

test('other pages and already collapsed articles proceed immediately', () => {
    const other = harness('example.com');
    assert.equal(other.scan().next().done, true);
    const ready = harness();
    ready.context.collapsed = true;
    assert.equal(ready.scan().next().done, true);
});

test('a fresh section prioritizes its lead and skips it in later passes', () => {
    const { context } = harness();
    const lead = {};
    const second = { closest: () => second };
    const branch = { querySelector: () => lead, contains: () => true };
    const batches = [];
    context.document.elementFromPoint = () => {
        assert.equal(batches[0][0], lead);
        return second;
    };
    context.scanSteps = function* (options) {
        batches.push(Array.from(options.firstBatch ? options.roots : options.alreadyScanned));
    };
    const run = () => context.scanFreshContent(new Set([branch]), true);
    const job = run();
    assert.equal(job.next().value, 'frame');
    assert.equal(job.next().done, true);
    assert.deepEqual(batches, [[lead], [second], [lead, second]]);

    // Text on the parent can change the child's inherited family.
    lead.parentElement = { childNodes: [{ nodeType: 3, data: 'Parent' }] };
    context.document.elementFromPoint = () => null;
    batches.length = 0;
    assert.equal(run().next().done, true);
    assert.deepEqual(batches, [[]]);
});

test('only an isolated Android reveal starts immediately after the mutation batch', () => {
    function dispatch({ android = true, concurrent = false, busy = false, tracked = false, lastScroll = 0 } = {}) {
        const section = { nodeType: 1, contains: () => true, closest: () => null, hasAttribute: () => false };
        const calls = [];
        let deliver;
        const context = vm.createContext({
            performance: { now: () => 500 }, lastScroll, scrollQuietMs: 150,
            scanFreshContent: () => ({}), sources: tracked ? new Map([[{}, {}]]) : new Map(),
            android, pendingFrame: 0, pendingScan: busy, canYield: true, pendingRoots: new Set(),
            document: { documentElement: {}, body: { contains: () => true }, readyState: 'complete' },
            MutationObserver: class { constructor(callback) { deliver = callback; } },
            isChatGpt: false, isWikipedia: false, highlightFamily: '', toolbarSelector: '',
            painted: new Map(), closedSections: new Map(), reuseSection: () => false,
            hasPaintedAncestor: () => false, isTextEdit: () => false,
            queueFrame() { context.pendingFrame = 1; },
            cancelAnimationFrame(id) { calls.push(id); },
            runFrame() { calls.push('start'); }
        });
        vm.runInContext(source.slice(source.indexOf('    const observer ='), source.indexOf('    function hasPaintedAncestor(')) +
            source.slice(source.indexOf('    function schedule('), source.indexOf('    function collapseRoots(')), context);
        const records = [{ type: 'attributes', attributeName: 'hidden', target: section }];
        if (concurrent) records.push({ type: 'attributes', attributeName: 'class', target: section });
        deliver(records);
        return calls;
    }
    assert.deepEqual(dispatch(), [1, 'start']);
    assert.deepEqual(dispatch({ android: false }), []);
    assert.deepEqual(dispatch({ concurrent: true }), []);
    assert.deepEqual(dispatch({ busy: true }), []);
    assert.deepEqual(dispatch({ tracked: true }), []);
    assert.deepEqual(dispatch({ lastScroll: 450 }), []);
});
