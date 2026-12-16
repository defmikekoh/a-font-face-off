const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');
const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');
const names = new Set(['getFontSizeScaleSelector', 'getHybridSelector', 'isInlineBodyTarget', 'elementHasOwnText', 'isHybridInlineTarget', 'filterInlineTmiTargets', 'getInlineMutationRoot', 'getHybridMutationSelector']);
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
function node({ tag = 'DIV', text = '', children = [], matches = true, guarded = false } = {}) {
    return {
        nodeType: 1, tagName: tag, children,
        childNodes: [...children, ...(text ? [{ nodeType: 3, nodeValue: text }] : [])],
        namespaceURI: tag === 'SVG' ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml',
        matches: () => matches, hasAttribute: key => key === 'data-affo-guard' && guarded,
    };
}
function harness() {
    const context = vm.createContext({
        usesHybridInlineTmiSelectors: () => true, isXCom: true, document: { body: {} },
        hybridSelectors: { serif: 'article span, p', sans: 'span, div, p', mono: 'code, pre' },
        lastReappliedEntry: {}, hasMeaningfulFontConfig: Boolean, shouldUseInlineApply: () => true,
        getAffoSelector: type => type,
        INLINE_MEANINGFUL_IGNORE_TAGS: { SCRIPT: true, STYLE: true },
        inlineConfigs: { sans: {} }, fontSizeScaleConfigs: {},
        getChatGptStreamTextRoot: () => null, isMeaningfulInlineAddedNode: () => true,
    });
    vm.runInContext(functions.join('\n'), context);
    return context;
}

test('hybrid target filtering omits empty and independently covered wrappers but retains inherited text', () => {
    const h = harness();
    const leaf = node({ tag: 'SPAN', text: 'Hi' });
    const wrapper = node({ children: [leaf] });
    const empty = node();
    const linkWrapper = node({ children: [node({ tag: 'A', text: 'Link', matches: false })] });
    const mixed = node({ text: 'own text', children: [leaf] });
    const icon = node({ children: [node({ tag: 'SVG', matches: false })] });
    const guardWrapper = node({ children: [node({ guarded: true, matches: false })] });
    const candidates = [wrapper, empty, linkWrapper, leaf, mixed, icon, guardWrapper];
    assert.deepEqual(Array.from(h.filterInlineTmiTargets('sans', candidates)), [linkWrapper, leaf, mixed]);
    assert.deepEqual(Array.from(h.filterInlineTmiTargets('mono', candidates)), candidates);
    h.usesHybridInlineTmiSelectors = () => false;
    assert.deepEqual(Array.from(h.filterInlineTmiTargets('sans', candidates)), candidates);
});

test('new short text and unmatched links revisit the nearest active candidate', () => {
    const h = harness(), wrapper = node();
    const link = node({ tag: 'A', text: 'Go', matches: false });
    link.closest = selector => { assert.equal(selector, 'sans'); return wrapper; };
    const text = { nodeType: 3, nodeValue: 'Go', parentElement: link };
    assert.equal(h.getInlineMutationRoot(text, h.getHybridMutationSelector()), wrapper);
    assert.equal(h.getInlineMutationRoot(link, h.getHybridMutationSelector()), wrapper);
    link.childNodes = [{ nodeType: 3, nodeValue: ' ' }];
    assert.equal(h.getInlineMutationRoot(text, h.getHybridMutationSelector()), null);
    h.inlineConfigs = {};
    h.fontSizeScaleConfigs = { sans: {} };
    assert.equal(h.getInlineMutationRoot(link, h.getHybridMutationSelector()), wrapper, 'Scale-only recovery still gets dynamic roots');
});

test('X reserves overlapping targets before panels finish loading and releases them on removal', () => {
    const h = harness();
    h.lastReappliedEntry = { sans: {}, serif: {}, mono: {} };
    assert.equal(h.getHybridSelector('mono'), 'code, pre');
    assert.equal(h.getHybridSelector('serif'), ':is(article span, p):not(code, pre, code *, pre *)');
    assert.equal(h.getHybridSelector('sans'), ':is(span, div, p):not(code, pre, code *, pre *, article span, p)');
    h.lastReappliedEntry = { sans: {} };
    assert.equal(h.getHybridSelector('sans'), 'span, div, p');
});

test('Body keeps text, line boxes and inherited targets while skipping layout and icons', () => {
    const h = harness();
    h.inlineConfigs = { body: {} };
    const label = node({ tag: 'SPAN' });
    const wrapper = node({ children: [label] });
    assert.equal(h.isInlineBodyTarget(wrapper, 'body *'), false);
    assert.equal(h.isInlineBodyTarget(label, 'body *'), false);
    const text = { nodeType: 3, parentElement: label, nodeValue: '1' };
    label.childNodes.push(text);
    assert.equal(h.getInlineMutationRoot(text, ''), label);
    assert.equal(h.isInlineBodyTarget(label, 'body *'), true);
    assert.equal(h.isInlineBodyTarget(node({ tag: 'P', children: [label] }), 'body *'), true);
    assert.equal(h.isInlineBodyTarget(node({ children: [node({ matches: false })] }), 'body *'), true);
    assert.equal(h.isInlineBodyTarget(node({ tag: 'SVG' }), 'body *'), false);
    h.isXCom = false;
    assert.equal(h.isInlineBodyTarget(wrapper, 'body *'), true);
});

test('custom face completion on X leaves application to font readiness', () => {
    const start = source.indexOf('      function notifyCustomFontLoaded(');
    const end = source.indexOf('      function loadCustomFontFaceJob(', start);
    assert.ok(start > 0 && end > start);
    let reads = 0;
    const context = vm.createContext({
        isXCom: true, shouldUseInlineApply: () => true, fontName: 'Andika', debugLog() {},
        document: { fonts: { get ready() { reads++; return { then() {} }; } } },
    });
    vm.runInContext(source.slice(start, end), context);
    context.notifyCustomFontLoaded(1);
    assert.equal(reads, 0);
    context.isXCom = false;
    context.notifyCustomFontLoaded(1);
    assert.equal(reads, 1);
});

test('X scales TMI text using the same targeting strategy as the font', () => {
    const h = harness();
    h.getThirdManInTextSelector = type => 'marked-' + type;
    h.getAffoSelector = type => 'hybrid-' + type;
    for (const inline of [false, true]) {
        h.usesHybridInlineTmiSelectors = () => inline;
        for (const type of ['sans', 'serif', 'mono']) {
            assert.equal(h.getFontSizeScaleSelector(type), (inline ? 'hybrid-' : 'marked-') + type);
        }
    }
});
