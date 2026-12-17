const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/content.js'), 'utf8');
function section(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return source.slice(from, to);
}

test('scale cleanup queries only previously scaled panels, once per removal', () => {
    const queries = [];
    const restored = [];
    const context = vm.createContext({
        fontSizeScaleConfigs: { serif: { fontSizeScale: 110 }, body: { fontSizeScale: 90 } },
        hasFontSizeScale: config => config?.fontSizeScale != null,
        getFontSizeScaleAttr: type => type,
        document: { querySelectorAll(selector) { queries.push(selector); return [{}]; } },
        restoreScaledFontSizeElement: (_, type) => restored.push(type),
        refreshFontSizeScaleObserver() {},
    });
    vm.runInContext(section('  function clearFontSizeScale(', '  function applyFontSizeScaleToTargets(') +
        section('  function clearFontSizeScalesNotInEntry(', '  function getActiveFontSizeScaleTypes('), context);
    context.clearFontSizeScalesNotInEntry({ serif: { fontSizeScale: 120 } });
    context.clearFontSizeScale('body');
    assert.deepEqual(queries, ['[body]']);
    context.clearAllFontSizeScales();
    context.clearAllFontSizeScales();
    assert.deepEqual(queries, ['[body]', '[serif]']);
    assert.deepEqual(restored, ['body', 'serif']);
});

test('storage edits filter the walker and apply work, while forced refreshes still visit every panel', () => {
    const calls = [];
    const context = vm.createContext({
        lastReappliedEntry: null,
        AFFOTextProtection: { setActive() {} },
        appliedFamilies: new Map(),
        scheduleFontCleanup() {},
        shouldSkipDuplicateEntryReapply: () => false,
        syncSrouletteCssTrackingForEntry() {},
        syncObservedTmiCssTypesFromEntry() {},
        clearFontSizeScalesNotInEntry() {},
        hasMeaningfulFontConfig: Boolean,
        shouldUseInlineApply: () => true,
        usesHybridInlineTmiSelectors: () => false,
        isResolvedSrouletteCssTarget: () => false,
        hasFontSizeScale: () => false,
        inlineConfigs: { serif: { fontConfig: { fontName: 'Georgia' } }, sans: { fontConfig: { fontName: 'Arial' } } },
        createTmiWalkerPromiseForEntry(entry) { calls.push(Object.keys(entry)); },
        buildPanelRules: () => [],
        applyReadyFontConfig(entry, config, type) { calls.push(type); },
    });
    vm.runInContext(section('  function panelIsCurrent(', '  function applyReadyFontConfig(') +
        section('  function reapplyStoredFontsFromEntry(', '  // Listen for custom font loaded'), context);
    const entry = { serif: { fontName: 'Georgia' }, sans: { fontName: 'Verdana' } };
    context.reapplyStoredFontsFromEntry(entry, { storageEdit: true });
    assert.deepEqual(calls, [['sans'], 'sans']);
    calls.length = 0;
    context.reapplyStoredFontsFromEntry(entry);
    assert.deepEqual(calls, [['serif', 'sans'], 'serif', 'sans']);

    // Dropping Serif transfers article spans to the unchanged Sans panel.
    calls.length = 0;
    Object.assign(context, {
        usesHybridInlineTmiSelectors: () => true,
        cleanupSharedInlineInfra: () => calls.push('stop'),
        clearAllFontSizeScales: () => calls.push('scales'),
        restoreProtectedInlineStyles: () => calls.push('restore'),
    });
    context.inlineConfigs.sans.fontConfig = entry.sans;
    context.reapplyStoredFontsFromEntry({ sans: entry.sans }, { storageEdit: true });
    assert.deepEqual(calls, ['stop', 'scales', 'restore', ['sans'], 'sans']);
});

test('compatible edits update only changed declaration blocks and retain important priority', () => {
    let reparses = 0;
    const writes = [];
    const rules = [0, 1].map(index => ({
        style: { set cssText(value) { writes.push([index, value]); } }
    }));
    const node = { sheet: { cssRules: rules }, set textContent(_) { reparses++; } };
    const context = vm.createContext({
        document: { getElementById: () => node },
        panelStyles: new WeakMap(),
        ensureStyleOrderChaser() {},
        shouldUseInlineApply: () => false,
        hasFontSizeScale: () => false,
        isResolvedSrouletteCssTarget: entry => !!entry.roulette,
    });
    vm.runInContext(section('  function panelCss(', '  function applyReadyFontConfig('), context);
    const plan = size => [{ selector: 'p', declarations: 'font-size: ' + size + 'px !important' },
        { selector: 'strong', declarations: 'font-weight: 700 !important' }];
    context.panelStyles.set(node, { sheet: node.sheet, rules: plan(16), config: { fontSize: 16 } });
    context.applyPanelRules('body', { fontSize: 18 }, plan(18));
    assert.equal(reparses, 0);
    assert.deepEqual(writes, [[0, 'font-size: 18px !important']]);
    assert.ok(context.panelIsCurrent({}, 'body', { fontSize: 18 }));
    assert.ok(!context.panelIsCurrent({ roulette: true }, 'body', { fontSize: 18 }));
    node.sheet = { cssRules: rules };
    assert.ok(!context.panelIsCurrent({}, 'body', { fontSize: 18 }));
    context.applyPanelRules('body', { fontSize: 20 }, plan(20));
    assert.equal(reparses, 1);
    context.applyPanelRules('body', { fontSize: 22 }, plan(22).slice(0, 1));
    assert.equal(reparses, 2);
});
