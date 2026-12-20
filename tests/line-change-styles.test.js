const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/content-line-styles.js'), 'utf8');

function fixture({ inline = false, blocked = false } = {}) {
    const rules = [];
    const layer = {
        cssRules: rules,
        insertRule(selector, index) {
            const values = new Map();
            rules.push({
                selector, values,
                style: {
                    setProperty(key, value, priority) {
                        assert.equal(priority, 'important');
                        values.set(key, value);
                    },
                    removeProperty(key) { values.delete(key); }
                }
            });
            return index;
        }
    };
    const sheet = {
        cssRules: [],
        insertRule(rule) {
            assert.equal(rule, '@layer affo-text {}');
            this.cssRules.push(layer);
        }
    };
    function element(important) {
        const attrs = new Map();
        if (important) attrs.set('style', 'page style');
        return {
            attrs,
            style: { getPropertyPriority: key => key === important ? 'important' : '' },
            hasAttribute: key => attrs.has(key),
            setAttribute: (key, value) => attrs.set(key, value),
            removeAttribute: key => attrs.delete(key)
        };
    }
    const root = element();
    const node = { sheet: blocked ? null : sheet, remove() { node.sheet = null; } };
    const context = vm.createContext({
        document: { documentElement: root, head: { prepend() {} }, createElement: () => node, querySelectorAll: () => [] }
    });
    vm.runInContext(source, context);
    const runtime = {
        shouldUseInlineApply: () => inline,
        buildInlineFontProperties: config => ({ 'font-family': config.fontName, 'letter-spacing': config.spacing ?? '0em' })
    };
    const entries = ['Arial', 'Georgia'].map(source => ({ source, target: { fontName: 'Charis' } }));
    const styles = context.AFFOLineStyles.create(entries, runtime);
    const target = styles.targets.get('arial');
    return { styles, entries, target, root, node, rules, element };
}

test('LC shares guard declarations, keeps line boxes separate and updates independently by source', () => {
    const { styles, entries, target, root, node, rules, element } = fixture();
    const guard = { color: 'rgb(1, 2, 3)' };
    const combined = { target, props: { ...target.props, ...guard }, guard };
    assert.equal(styles.paint(element(), combined), 'r0 g0');
    assert.equal(styles.paint(element(), combined), 'r0 g0');
    assert.equal(styles.paint(element(), { props: guard, guard }), 'g0');
    assert.equal(styles.paint(element(), { target, props: target.box, box: true }), 'b0');
    const other = styles.targets.get('georgia');
    assert.equal(styles.paint(element(), { target: other, props: other.props }), 'r1');
    assert.equal(rules.length, 4);
    assert.equal(root.hasAttribute('data-affo-lc-active'), true);
    assert.ok(styles.update([entries[1], { source: 'ARIAL', target: { fontName: 'Tahoma', spacing: '0.03em' } }]));
    assert.deepEqual(rules.map(rule => rule.values.get('font-family')), ['Tahoma', undefined, 'Tahoma', 'Charis']);
    assert.equal(rules[0].values.get('letter-spacing'), '0.03em');
    assert.equal(rules[1].values.get('color'), guard.color);
    assert.equal(rules[2].values.has('letter-spacing'), false);
    styles.clear(new Map());
    assert.equal(root.hasAttribute('data-affo-lc-active'), false);
    assert.equal(node.sheet, null);
});

test('LC validates all edits before writing and rejects changed property sets, sources and scaling', () => {
    const { styles, entries, target, rules, element } = fixture();
    styles.paint(element(), { target, props: target.props });
    for (const change of [{ fontColor: 'red' }, { fontSizeScale: 125 }]) {
        assert.equal(styles.update([{ source: 'Arial', target: { fontName: 'Georgia' } },
            { source: 'Georgia', target: { fontName: 'Charis', ...change } }]), false);
    }
    assert.equal(styles.update([entries[0], entries[0]]), false);
    assert.equal(styles.update(entries.slice(0, 1)), false);
    assert.equal(rules[0].values.get('font-family'), 'Charis');
});

test('LC keeps inline ownership for domain policy, blocked sheets, important properties and scaling', () => {
    for (const options of [{ inline: true }, { blocked: true }, { important: 'font-family' }, { scaled: true }]) {
        const { styles, entries, target, rules, element } = fixture(options);
        if (options.scaled) target.config.fontSizeScale = 125;
        assert.equal(styles.paint(element(options.important), { target, props: target.props }), null);
        assert.equal(rules.length, 0);
        assert.equal(styles.update(entries), false);
    }
});

test('LC edits distinct skipped prefixes and line boxes without changing ordinary stacks', () => {
    const { styles, entries, rules, element } = fixture();
    const stack = { tokens: ['"Emoji, One"', 'Arial', 'serif'], index: 1 };
    const variant = styles.forStack('arial', stack);
    assert.equal(styles.forStack('arial', stack), variant);
    const other = styles.forStack('arial', { tokens: ['Flags', 'Arial'], index: 1 });
    for (const target of [variant, other, styles.targets.get('arial')]) {
        styles.paint(element(), { target, props: target.props });
        styles.paint(element(), { target, props: target.box, box: true });
    }
    assert.equal(variant.props['font-family'], '"Emoji, One", Charis, serif');
    assert.ok(styles.update([{ source: 'Arial', target: { fontName: 'Tahoma' } }, entries[1]]));
    assert.deepEqual(rules.map(rule => rule.values.get('font-family')),
        ['"Emoji, One", Tahoma, serif', 'Flags, Tahoma', 'Tahoma'].flatMap(value => [value, value]));
});
