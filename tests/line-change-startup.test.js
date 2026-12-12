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
