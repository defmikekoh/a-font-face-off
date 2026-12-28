const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/content-line-change.js'), 'utf8');
const uiSelectors = source.slice(source.indexOf('    const staticUI ='), source.indexOf('    let pendingRoots ='));
const startup = source.slice(source.indexOf('    function* scanFreshContent('), source.indexOf('    function* scanSteps('));

function harness(hostname = 'en.wikipedia.org') {
    const paragraph = { closest: selector => selector === 'p' ? paragraph : null };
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

test('Android prioritizes one short article body hit between paragraphs on any host', () => {
    const { context, scan } = harness('example.com');
    let count = 17;
    const body = {
        childNodes: [],
        getElementsByTagName: () => ({ item: index => index < count ? {} : null }),
        contains: p => p.parentElement === body
    };
    let paragraph = null;
    let otherBody;
    context.document.elementFromPoint = x => ({
        closest: selector => selector === 'p' ? paragraph : (x > 180 && otherBody) || body
    });
    const batches = [];
    context.scanSteps = function* (options) {
        batches.push(Array.from(options.firstBatch ? options.roots : options.alreadyScanned));
    };
    function run() {
        scan().next();
        return batches.splice(0);
    }
    assert.deepEqual(run(), [[body], [body]]);
    paragraph = { parentElement: body };
    count = 40;
    assert.deepEqual(run(), [[body], [body]]);
    count = 41;
    assert.deepEqual(run(), [[paragraph], [paragraph]]);
    count = 17;
    context.window.scrollY = 600;
    assert.deepEqual(run(), [[paragraph], [paragraph]]);
    context.window.scrollY = 0;
    otherBody = {};
    assert.deepEqual(run(), [[paragraph], [paragraph]]);
    otherBody = null;
    paragraph = {};
    assert.deepEqual(run(), [[paragraph], [paragraph]]);
    paragraph = null;
    body.parentElement = { childNodes: [{ nodeType: 3, data: 'Parent text' }] };
    assert.deepEqual(run(), [[]]);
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
        const section = { nodeType: 1, contains: () => true, closest: () => null, matches: () => false, hasAttribute: () => false };
        const calls = [];
        let deliver;
        const context = vm.createContext({
            performance: { now: () => 500 }, lastScroll, scrollQuietMs: 150,
            scanFreshContent: () => ({}), sources: tracked ? new Map([[{}, {}]]) : new Map(),
            android, pendingFrame: 0, pendingScan: busy, canYield: true, pendingRoots: new Set(),
            document: { documentElement: {}, body: { contains: () => true }, readyState: 'complete' },
            MutationObserver: class { constructor(callback) { deliver = callback; } },
            isChatGpt: false, isX: false, isWikipedia: false, highlightFamily: '', toolbarSelector: '',
            painted: new Map(), closedSections: new Map(), reuseSection: () => false,
            hasPaintedAncestor: () => false, isTextEdit: () => false,
            queueFrame() { context.pendingFrame = 1; },
            cancelAnimationFrame(id) { calls.push(id); },
            runFrame() { calls.push('start'); }
        });
        vm.runInContext(uiSelectors + source.slice(source.indexOf('    const observer ='), source.indexOf('    function hasPaintedAncestor(')) +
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

test('HTML fragments with whitespace and comments keep new articles on the fresh scan path', () => {
    let deliver;
    const calls = [];
    const context = vm.createContext({
        MutationObserver: class { constructor(callback) { deliver = callback; } },
        document: { documentElement: {}, body: { contains: () => true } },
        isX: false, isWikipedia: false, isChatGpt: false, highlightFamily: '', toolbarSelector: '',
        painted: new Map(), hasPaintedAncestor: () => false, replacesEmptyPlaceholder: () => false,
        affectsStyles: node => node.stylesheet, isTextEdit: () => false,
        schedule: (root, fresh) => calls.push([root, fresh])
    });
    vm.runInContext(uiSelectors + source.slice(source.indexOf('    const observer ='),
        source.indexOf('    function untrackedBranch(')), context);
    const target = { nodeType: 1, closest: () => null };
    const article = { nodeType: 1 };
    const append = extra => {
        deliver([{ type: 'childList', target, removedNodes: [],
            addedNodes: [{ nodeType: 3, data: '\n  ' }, article, { nodeType: 8 }, extra] }]);
        return calls.splice(0);
    };
    const second = { nodeType: 1 };
    assert.deepEqual(append(second), [[article, true], [second, true]]);
    assert.deepEqual(append({ nodeType: 3, data: 'text' }), [[undefined, undefined]]);
    assert.deepEqual(append({ nodeType: 1, stylesheet: true }), [[undefined, undefined]]);
});

test('X isolates feed animations and detached articles without masking typography edits', () => {
    let deliver;
    const calls = [];
    const style = {
        cssText: '',
        removeProperty(name) {
            this.cssText = this.cssText.split(';').filter(item => !item.startsWith(name + ':')).join(';');
        }
    };
    const context = vm.createContext({
        MutationObserver: class { constructor(callback) { deliver = callback; } },
        document: { documentElement: {}, body: { contains: () => true }, createElement: () => ({ style }) },
        isX: true, isWikipedia: false, isChatGpt: false, highlightFamily: '', toolbarSelector: '',
        pendingScan: null, closedSections: new Map(), painted: new Map(), sourceSummary: {},
        hasPaintedAncestor: () => false, isTextEdit: () => false,
        affectsStyles: node => node.stylesheet,
        schedule: root => calls.push(root || 'global'),
        restoreStyles: roots => calls.push(...roots)
    });
    vm.runInContext(uiSelectors + source.slice(source.indexOf('    let scratchStyle;'), source.indexOf('    function untrackedBranch(')) +
        source.slice(source.indexOf('    function inheritanceRoot('), source.indexOf('    function hasPaintedAncestor(')), context);
    const target = { nodeType: 1, matches: () => false, closest: () => null, getAttribute: () => 'transform:scale(.9);opacity:0' };
    const edit = oldValue => deliver([{ type: 'attributes', attributeName: 'style', target, oldValue }]);
    edit('transform:translateY(2px)');
    assert.deepEqual(calls, []);
    edit('transform:none;font-family:Georgia!important');
    edit('display:none');
    context.isX = false;
    edit('transform:none');
    assert.deepEqual(calls.splice(0), [target, target, 'global']);
    context.isX = true;

    const attribute = (el, attributeName) => deliver([{
        type: 'attributes', attributeName, target: el, addedNodes: [], removedNodes: []
    }]);
    const wrapper = { ...target, closest: selector => selector.includes('aside') ? wrapper : null };
    attribute(wrapper, 'class');
    attribute(wrapper, 'style');
    assert.deepEqual(calls, []);
    attribute(wrapper, 'role');
    deliver([{ type: 'childList', target: wrapper, addedNodes: [{ stylesheet: true }], removedNodes: [] }]);
    assert.deepEqual(calls.splice(0), [wrapper, 'global']);

    const owner = { ...target };
    const nested = { ...target, parentElement: owner };
    context.painted.set(owner, {});
    attribute(nested, 'class');
    attribute({ ...target, closest: selector => selector === 'p' ? nested : null }, 'class');
    attribute({ ...target, parentElement: context.document.body }, 'class');
    context.highlightFamily = 'Arial';
    attribute(nested, 'class');
    context.highlightFamily = '';
    assert.deepEqual(calls.splice(0), [owner, owner, 'global', 'global']);

    const tweet = { nodeType: 1, matches: selector => selector === 'article', isConnected: false };
    const next = { nodeType: 1 };
    const replace = () => deliver([{ type: 'childList', target, removedNodes: [tweet], addedNodes: [next] }]);
    replace();
    assert.deepEqual(calls.splice(0), [tweet, next]);
    assert.equal(context.sourceSummary, null);
    const button = { nodeType: 1, matches: selector => selector.includes('button'), isConnected: false };
    deliver([{ type: 'childList', target, removedNodes: [button], addedNodes: [] }]);
    assert.deepEqual(calls.splice(0), [button]);
    const player = { ...target, closest: selector => selector === '[role="group"]'
        ? { querySelector: name => name === 'video' } : null };
    const controls = { ...target, isConnected: false };
    const swapControls = () => deliver([{ type: 'childList', target: player, removedNodes: [controls], addedNodes: [next] }]);
    swapControls();
    assert.deepEqual(calls.splice(0), [controls, next]);
    controls.stylesheet = true;
    swapControls();
    assert.deepEqual(calls.splice(0), ['global']);
    tweet.isConnected = true;
    replace();
    tweet.isConnected = false;
    tweet.stylesheet = true;
    replace();
    tweet.stylesheet = false;
    context.painted.set(target, {});
    replace();
    assert.deepEqual(calls, ['global', 'global', 'global']);
});

test('Android LC resumes main reads between frames, pauses on scroll and schedules writes on frames', () => {
    const timers = [];
    const frames = [];
    const steps = [];
    let now = 500;
    const context = vm.createContext({
        pendingFrame: 1, resumeTimer: 0, pendingRoots: new Set(),
        lastScroll: 0, scrollQuietMs: 150, scanBudgetMs: 8,
        performance: { now: () => now },
        observer: { disconnect() {} }, observePage() {},
        requestAnimationFrame(fn) { return frames.push(fn); },
        setTimeout(fn, ms) { return timers.push({ fn, ms }); },
        pendingScan: (function* () {
            steps.push('read');
            now += 9;
            yield 'read';
            steps.push('write');
            now += 9;
            yield;
            steps.push('done');
        })(),
    });
    vm.runInContext(source.slice(source.indexOf('    function resumeAfter('),
        source.indexOf('    if (android) {', source.indexOf('    function runFrame('))), context);
    context.runFrame();
    assert.equal(timers[0].ms, 0);
    assert.equal(frames.length, 0);
    context.lastScroll = now;
    timers.shift().fn();
    assert.deepEqual(steps, ['read']);
    assert.equal(timers[0].ms, 150);
    now += 150;
    timers.shift().fn();
    frames.shift()();
    assert.deepEqual(steps, ['read', 'write']);
    assert.equal(timers.length, 0);
    frames.shift()();
    assert.deepEqual(steps, ['read', 'write', 'done']);
    assert.equal(frames.length, 0);
});

test('LC rejects stale percentage snapshots before writing any owner', () => {
    const entry = { config: { fontSizeScale: 125 } };
    const size = { target: entry, baseSize: 16, applied: '20px' };
    const owner = priority => ({
        isConnected: true,
        style: {
            getPropertyValue: () => '20px',
            getPropertyPriority: () => priority,
            setProperty() { assert.fail('partial write'); }
        }
    });
    const context = vm.createContext({
        styles: { targets: new Map([['arial', entry]]) },
        observer: { takeRecords: () => [], disconnect() { assert.fail('premature write phase'); } },
        painted: new Map([owner('important'), owner('')].map(el => [el, new Map([['font-size', size]])])),
    });
    vm.runInContext(source.slice(source.indexOf('    function updateScales('), source.indexOf('    function configure(')), context);
    const edit = target => context.updateScales([{ source: 'Arial', target }]);
    assert.equal(edit({ fontSizeScale: 150 }), false);
    context.painted.clear();
    assert.equal(edit({ fontSizeScale: 150, letterSpacing: 0 }), false);
    assert.equal(edit({ fontSize: 24 }), false);
    context.observer.takeRecords = () => [{}];
    assert.equal(edit({ fontSizeScale: 150 }), false);
    assert.equal(entry.config.fontSizeScale, 125);
});

test('X ignores toolbar height changes with a desktop UA on touch screens but rescans on width changes', () => {
    for (const [isX, maxTouchPoints, expected] of [[true, 5, 0], [true, 0, 1], [false, 5, 1]]) {
        let resize;
        let scans = 0;
        const window = { innerWidth: 813, addEventListener(type, fn) { resize = fn; } };
        vm.runInNewContext(source.slice(source.indexOf('    const ignoreHeightResize'), source.indexOf('    globalThis.AFFOLineChange =')), {
            window, navigator: { maxTouchPoints }, isX, android: false, rules: [{}],
            invalidateList() {}, schedule() { scans++; }
        });
        resize();
        assert.equal(scans, expected);
        window.innerWidth = 908;
        resize();
        assert.equal(scans, expected + 1);
    }
});

test('Firefox X flattens only multiline text spans sharing their post line box target', () => {
    const boxes = source.slice(source.indexOf('            const boxes = new Set();'),
        source.indexOf('            for (const box of boxes)'));
    const flatten = source.slice(source.indexOf('            for (const [el, block] of wrappedText)'),
        source.indexOf('            for (const [el, change] of changes)'));
    const target = {};
    const block = { tagName: 'DIV', closest: () => block };
    const span = {
        tagName: 'SPAN', parentElement: block, closest: () => block,
        textContent: 'intro\ninterior\nend', childElementCount: 0
    };
    function render({ geckoX = true, boxTarget = target, ...props } = {}) {
        const change = { props: { 'font-size': '20px' }, target };
        const changes = new Map([[{ ...span, ...props }, change], [block, { target: boxTarget }]]);
        vm.runInNewContext(boxes + flatten, { changes, geckoX, isX: true, getComputedStyle: () => ({ display: 'inline' }) });
        return change;
    }
    assert.equal(render().props.display, 'contents');
    assert.equal(render().guard.display, 'contents');
    // X's translated post has neither lang nor data-testid="tweetText".
    const article = { tagName: 'ARTICLE' };
    const wrapper = { parentElement: block, matches: selector => selector.split(',').includes('span') };
    const translated = render({
        parentElement: wrapper,
        closest: selector => selector.split(',').includes('div.whitespace-pre-wrap.letterforms-chirp') ? block : article
    });
    assert.equal(translated.props.display, 'contents');
    for (const option of [{ childElementCount: 1 }, { textContent: 'one line' }, { boxTarget: {} }, { geckoX: false }]) {
        assert.equal(render(option).props.display, undefined);
    }
});

test('ChatGPT Line Change ignores the composer inside main but still tracks messages', () => {
    const main = { contains: () => true };
    const composer = { nodeType: 1, matches: selector => selector === '.thread-composer-column' };
    const card = { nodeType: 1, closest: selector => composer.matches(selector) ? composer : null };
    const message = { nodeType: 1, closest: () => null, matches: () => false };
    const context = vm.createContext({ isChatGpt: true, chatGptScanRoots: [main] });
    vm.runInContext(uiSelectors + source.slice(source.indexOf('    function composerMutation('),
        source.indexOf('    function schedule(')), context);
    assert.ok(vm.runInContext('excludedOwners', context).split(',').includes('.thread-composer-column'));
    assert.ok(!vm.runInNewContext(uiSelectors + 'excludedOwners', { isChatGpt: false }).includes('thread-composer-column'));
    const affects = context.affectsChatGptContent;
    assert.equal(affects({ type: 'attributes', target: card, attributeName: 'class' }), false);
    assert.equal(affects({ type: 'characterData', target: { nodeType: 3, parentElement: card } }), false);
    const removal = { type: 'childList', target: message, removedNodes: [composer], addedNodes: [] };
    assert.equal(affects(removal), false);
    assert.equal(affects({ ...removal, addedNodes: [message] }), true);
    assert.equal(affects({ type: 'characterData', target: { nodeType: 3, parentElement: message } }), true);
});
