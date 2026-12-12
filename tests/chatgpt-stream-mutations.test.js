const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');

const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');
const names = new Set(['deferCollapsedTmiNode', 'insideCollapsedTmiRoot', 'anyMutationConsumerActive', 'getChatGptStreamTextRoot', 'getInlineMutationRoot', 'getHybridMutationSelector', 'ensureSharedDomObserver',
    'maybeCleanupSharedDomObserver', 'dispatchMeaningfulMutations', 'isMeaningfulInlineAddedNode',
    'elementHasOwnText', 'directTextHasMinNonWhitespace', 'markTypesInRoots',
    'getMutationTmiTypes', 'drainMeaningfulMutations']);
const functions = [];
function collect(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration' && names.has(node.id.name)) functions.push(source.slice(node.start, node.end));
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(collect);
        else if (value && typeof value === 'object') collect(value);
    }
}
collect(acorn.parse(source, { ecmaVersion: 2022 }));
assert.equal(functions.length, names.size);

function paragraph({ message = true, pruned = false, marked = false } = {}) {
    const attrs = new Map(marked ? [['data-affo-font-type', 'sans']] : []);
    const p = {
        nodeType: 1, tagName: 'P', children: [], childNodes: [], connected: true, message, pruned,
        hasAttribute: name => attrs.has(name),
        getAttribute: name => attrs.get(name),
        contains(node) { return this === node || this.children.some(child => child.contains(node)); },
        attrs
    };
    return p;
}
function text(parent, value) {
    const node = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(node);
    return node;
}

function harness(chatgpt = true) {
    const timers = new Map();
    const classified = [];
    const walked = [];
    let callback;
    let observed;
    let nextId = 0;
    let now = 0;
    const context = vm.createContext({
        isChatGpt: chatgpt,
        startBeforeParsing: false, minervaWaitUntil: 0,
        deferredTmiRoots: new WeakSet(), sharedDomObserver: null, sharedDomDebounceTimer: null, pendingMeaningfulRoots: new Set(),
        dynamicMutationJob: null, fontSizeScaleConfigs: {},
        usesHybridInlineTmiSelectors: () => false,
        WALKER_YIELD_BUDGET_MS: 8, clockStep: 0,
        getAffoNow: () => { now += context.clockStep; return now; },
        inlineObserverWanted: false, inlineConfigs: {},
        getObservedTmiCssTypes: () => ['sans'], getActiveFontSizeScaleTypes: () => [],
        isInsideInteractiveSubtree: node => !!(node.parentElement || node).pruned,
        isInsideTmiPrunedSubtree: node => node.pruned,
        isTmiPrunedSubtreeRoot: node => node.pruned,
        isInsideChatGptContent: node => node.message,
        isInOrContainsChatGptContent: node => !chatgpt || node.message,
        resetFixedPositionUiCache() {},
        elementMayOwnTmiText: node => node.childNodes.some(child => /\S/.test(child.nodeValue || '')),
        markElementForTypes(node, _cs, types, _counts, writes, scoped) {
            assert.equal(scoped, true);
            writes.push(() => {
                classified.push(node);
                node.attrs.set('data-affo-font-type', Object.keys(types)[0]);
            });
        },
        window: { getComputedStyle: node => node.style || ({ display: 'block', visibility: 'visible' }) },
        document: {
            documentElement: {}, contains: node => node.connected,
            createTreeWalker(root) {
                walked.push(root);
                const nodes = root.children;
                return {
                    currentNode: root,
                    nextNode() {
                        const index = nodes.indexOf(this.currentNode);
                        const next = nodes.slice(index + 1).find(node => !node.pruned);
                        if (next) this.currentNode = next;
                        return next || null;
                    }
                };
            }
        },
        NodeFilter: { SHOW_ELEMENT: 1 },
        MutationObserver: class {
            constructor(fn) { callback = fn; }
            observe(_root, options) { observed = options; }
            disconnect() {}
        },
        INLINE_MEANINGFUL_IGNORE_TAGS: { SCRIPT: true, STYLE: true },
        INLINE_MEANINGFUL_MIN_TEXT: 10, INLINE_MEANINGFUL_MIN_CHILDREN: 1,
        INLINE_REAPPLY_DEBOUNCE_MS: 250,
        setTimeout(fn) { timers.set(++nextId, fn); return nextId; },
        clearTimeout(id) { timers.delete(id); },
        debugLog() {}
    });
    vm.runInContext(functions.join('\n'), context);
    context.ensureSharedDomObserver();
    return {
        context, timers, classified, walked, observed,
        mutate: records => callback(records),
        flush() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); }
    };
}

for (const type of ['childList', 'characterData']) {
    test('classifies a previously empty ChatGPT paragraph when text arrives via ' + type, () => {
        const h = harness();
        const p = paragraph();
        h.mutate([{ type: 'childList', target: paragraph(), addedNodes: [p] }]);
        assert.equal(h.timers.size, 0, 'An empty paragraph should not trigger a walk');
        const token = text(p, 'Hi');
        h.mutate([type === 'characterData'
            ? { type, target: token }
            : { type, target: p, addedNodes: [token] }]);
        h.flush();
        assert.deepEqual(h.classified, [p]);
        assert.deepEqual(h.walked, [p], 'Only the new text owner should be walked');
        assert.equal(p.attrs.get('data-affo-font-type'), 'sans');
    });
}

test('deduplicates streamed tokens across batches without postponing the first flush', () => {
    const h = harness();
    const p = paragraph();
    const token = text(p, 'A');
    for (let i = 0; i < 50; i++) {
        token.nodeValue += ' text';
        h.mutate([{ type: 'characterData', target: token }]);
    }
    assert.deepEqual([...h.timers.keys()], [1], 'Streaming must not continually restart the timer');
    assert.equal(h.context.pendingMeaningfulRoots.size, 1);
    h.flush();
    assert.deepEqual(h.classified, [p]);
    for (let i = 0; i < 50; i++) h.mutate([{ type: 'characterData', target: token }]);
    assert.equal(h.timers.size, 0, 'Already marked text needs no additional work');
});

test('revisits the missed paragraph even if a later emphasis element is already marked', () => {
    const h = harness();
    const p = paragraph();
    const em = paragraph({ marked: true });
    em.tagName = 'EM';
    p.children.push(em);
    const token = text(p, 'The unstyled second paragraph');
    h.mutate([{ type: 'childList', target: p, addedNodes: [token] }]);
    h.flush();
    assert.deepEqual(h.classified, [p]);
});

test('ignores composer/sidebar, pruned UI, whitespace and detached text owners', () => {
    const h = harness();
    for (const options of [{ message: false }, { pruned: true }]) {
        const p = paragraph(options);
        h.mutate([{ type: 'characterData', target: text(p, 'Some input text') }]);
    }
    const p = paragraph();
    h.mutate([{ type: 'characterData', target: text(p, '   ') }]);
    assert.equal(h.timers.size, 0);
    const detached = paragraph();
    h.mutate([{ type: 'characterData', target: text(detached, 'Removed before flush') }]);
    detached.connected = false;
    h.flush();
    assert.deepEqual(h.classified, []);
});

test('non-ChatGPT pages retain child-list debounce without characterData observation', () => {
    const h = harness(false);
    assert.equal(h.observed.characterData, false);
    const p = paragraph();
    const token = text(p, 'Some text');
    h.mutate([{ type: 'childList', target: p, addedNodes: [token] }]);
    assert.equal(h.timers.size, 0);
    text(p, 'More than ten characters');
    h.mutate([{ type: 'childList', target: paragraph(), addedNodes: [p] }]);
    h.mutate([{ type: 'childList', target: paragraph(), addedNodes: [p] }]);
    assert.deepEqual([...h.timers.keys()], [2]);
    h.flush();
    assert.deepEqual(h.classified, [p]);
});

test('cleanup cancels pending text work when the last consumer is disabled', () => {
    const h = harness();
    const p = paragraph();
    h.mutate([{ type: 'characterData', target: text(p, 'pending text') }]);
    h.context.getObservedTmiCssTypes = () => [];
    h.context.maybeCleanupSharedDomObserver();
    assert.equal(h.timers.size, 0);
    assert.equal(h.context.pendingMeaningfulRoots.size, 0);
    assert.equal(h.context.sharedDomObserver, null);
});

test('yields large scans, serializes later batches, and scales only after classification', async () => {
    const h = harness(false);
    h.context.clockStep = 5;
    const root = paragraph();
    for (let i = 0; i < 8; i++) {
        const p = paragraph();
        text(p, 'A paragraph with enough content');
        p.parentElement = root;
        root.children.push(p);
    }
    const scaled = [];
    h.context.inlineObserverWanted = true;
    h.context.inlineConfigs.sans = {};
    h.context.applyInlineStylesInRoots = roots => {
        assert.ok(roots.every(r => !r.children.length || r.children.every(p => p.attrs.has('data-affo-font-type'))));
    };
    h.context.fontSizeScaleConfigs.sans = { fontSizeScale: 125 };
    h.context.getActiveFontSizeScaleTypes = () => ['sans'];
    h.context.applyFontSizeScaleInRoots = (_config, _type, roots) => {
        scaled.push(...roots);
        assert.ok(roots.every(r => !r.children.length || r.children.every(p => p.attrs.has('data-affo-font-type'))));
    };
    h.context.applyInlineFontSizeScale = (_cfg, type, roots) => h.context.applyFontSizeScaleInRoots(_cfg, type, roots);
    const done = h.context.dispatchMeaningfulMutations([root, root.children[0]]);
    assert.ok(h.classified.length < 8);
    assert.equal(scaled.length, 0);
    const later = paragraph();
    text(later, 'A later batch must still be classified');
    assert.equal(h.context.dispatchMeaningfulMutations([later]), done);
    for (let i = 0; i < 30 && h.context.dynamicMutationJob; i++) { h.flush(); await Promise.resolve(); }
    await done;
    assert.equal(h.classified.length, 9, 'Union classification should not repeat for the scale consumer');
    assert.deepEqual(scaled, [root, later]);
});

test('reset cancels a yielded scan and never reapplies downstream styles', async () => {
    const h = harness(false);
    h.context.clockStep = 10;
    const roots = Array.from({ length: 8 }, () => { const p = paragraph(); text(p, 'Readable text'); return p; });
    const done = h.context.dispatchMeaningfulMutations(roots);
    const before = h.classified.length;
    assert.ok(before > 0 && before < roots.length);
    h.context.getObservedTmiCssTypes = () => [];
    h.context.maybeCleanupSharedDomObserver();
    h.flush();
    await done;
    assert.equal(h.classified.length, before);
    assert.equal(h.timers.size, 0);
    assert.equal(h.context.dynamicMutationJob, null);
});

test('yielded scans skip detached roots and types disabled between chunks', async () => {
    const h = harness(false);
    h.context.clockStep = 10;
    const roots = Array.from({ length: 4 }, () => { const p = paragraph(); text(p, 'Readable text'); return p; });
    const done = h.context.dispatchMeaningfulMutations(roots);
    roots[1].connected = false;
    h.flush();
    assert.equal(h.classified.length, 1);
    h.context.getObservedTmiCssTypes = () => [];
    h.flush();
    await done;
    assert.equal(h.classified.length, 1);
});

for (const change of ['remove', 'prune']) {
    test('resumes past a cursor that the page changes between chunks: ' + change, async () => {
        const h = harness(false);
        h.context.clockStep = 10;
        const root = paragraph();
        root.children = Array.from({ length: 4 }, () => {
            const p = paragraph();
            p.parentElement = root;
            text(p, 'Readable child paragraph');
            return p;
        });
        const cursor = root.children[0];
        const done = h.context.dispatchMeaningfulMutations([root]);
        assert.equal(h.classified.length, 0, 'First chunk visits the textless root only');
        if (change === 'remove') root.children.splice(0, 1);
        else cursor.pruned = true;
        for (let i = 0; i < 15 && h.context.dynamicMutationJob; i++) { h.flush(); await Promise.resolve(); }
        await done;
        assert.equal(h.classified.length, 3);
        assert.equal(h.classified.includes(cursor), false);
    });
}

test('disabling one type during a yielded scan leaves the other active type eligible', async () => {
    const h = harness(false);
    h.context.clockStep = 10;
    h.context.getObservedTmiCssTypes = () => ['serif', 'sans'];
    const roots = Array.from({ length: 3 }, () => { const p = paragraph(); text(p, 'Readable text'); return p; });
    const done = h.context.dispatchMeaningfulMutations(roots);
    assert.equal(roots[0].attrs.get('data-affo-font-type'), 'serif');
    h.context.getObservedTmiCssTypes = () => ['sans'];
    for (let i = 0; i < 10 && h.context.dynamicMutationJob; i++) { h.flush(); await Promise.resolve(); }
    await done;
    assert.equal(roots[1].attrs.get('data-affo-font-type'), 'sans');
    assert.equal(roots[2].attrs.get('data-affo-font-type'), 'sans');
});

test('an X mutation burst resolves each active selector once and checks each added element once', () => {
    const h = harness(false);
    const ctx = h.context;
    ctx.usesHybridInlineTmiSelectors = () => true;
    ctx.inlineConfigs.sans = {};
    ctx.fontSizeScaleConfigs.serif = {};
    const selectors = [];
    ctx.getAffoSelector = type => { selectors.push(type); return type; };
    const root = paragraph();
    let checks = 0;
    ctx.isMeaningfulInlineAddedNode = el => { checks++; return el === root; };
    root.closest = () => null;
    h.mutate([{ type: 'childList', target: paragraph(), addedNodes: [root, ...Array.from({ length: 99 }, () => paragraph())] }]);
    assert.deepEqual(selectors, ['serif', 'sans']);
    assert.equal(checks, 100);
    assert.deepEqual([...ctx.pendingMeaningfulRoots], [root]);
});

test('TMI marks an until-found subtree on reveal and reuses it on reopening', async () => {
    const h = harness(false);
    assert.deepEqual(Array.from(h.observed.attributeFilter), ['hidden', 'open']);
    const section = paragraph();
    const child = paragraph();
    child.parentElement = section;
    section.children.push(child);
    text(child, 'A hidden article paragraph');
    section.attrs.set('hidden', 'until-found');
    section.style = { display: 'block', contentVisibility: 'hidden' };
    await h.context.dispatchMeaningfulMutations([child]);
    assert.deepEqual(h.walked, []);
    const toggle = () => h.mutate([{ type: 'attributes', target: section, attributeName: 'hidden' }]);
    section.attrs.delete('hidden');
    toggle();
    await h.context.dynamicMutationJob.promise;
    assert.deepEqual(h.classified, [child]);
    section.attrs.set('hidden', 'until-found');
    toggle();
    section.attrs.delete('hidden');
    toggle();
    assert.deepEqual(h.walked, [section]);
    assert.equal(h.context.dynamicMutationJob, null);
});

test('TMI respects CSS overrides and waits for the outer disclosure to open', () => {
    const h = harness(false);
    const details = paragraph();
    details.tagName = 'DETAILS';
    const summary = paragraph();
    summary.parentElement = details;
    summary.matches = selector => selector === 'summary:first-of-type';
    assert.equal(h.context.deferCollapsedTmiNode(summary), false);
    const inner = paragraph();
    inner.attrs.set('hidden', '');
    assert.equal(h.context.deferCollapsedTmiNode(inner), false);
    inner.style = { display: 'none' };
    assert.equal(h.context.deferCollapsedTmiNode(inner), true);
    inner.parentElement = details;
    inner.matches = () => false;
    inner.attrs.delete('hidden');
    h.mutate([{ type: 'attributes', target: inner, attributeName: 'hidden' }]);
    assert.deepEqual(h.walked, []);
    details.open = true;
    h.mutate([{ type: 'attributes', target: details, attributeName: 'open' }]);
    assert.deepEqual(h.walked, [details]);
});

test('parser insertions wait for Minerva and recheck live ancestors before scanning', async () => {
    const h = harness(false);
    const section = paragraph();
    const child = paragraph();
    child.parentElement = section;
    section.children.push(child);
    text(child, 'The page is still building this section');
    h.context.minervaWaitUntil = 1500;
    h.mutate([{ type: 'childList', target: section, addedNodes: [child] }]);
    h.flush();
    assert.deepEqual(h.walked, []);
    assert.equal(h.timers.size, 1);
    section.attrs.set('hidden', 'until-found');
    section.style = { contentVisibility: 'hidden' };
    h.context.minervaWaitUntil = 0;
    h.flush();
    await h.context.dynamicMutationJob.promise;
    assert.deepEqual(h.classified, []);
    assert.equal(h.context.deferredTmiRoots.has(section), true);
    assert.equal(h.timers.size, 0);
});
