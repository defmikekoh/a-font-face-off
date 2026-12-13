const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');

// Exercise the real detector without constructing the WhatFont overlay UI.
const source = fs.readFileSync(require.resolve('../src/whatfont_core.js'), 'utf8');
let detector, weightDisplay;
function collect(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Property' && node.key.name === 'detectVariableAxes') detector = source.slice(node.value.start, node.value.end);
    if (node.type === 'Property' && node.key.name === 'getWeightDisplay') weightDisplay = source.slice(node.value.start, node.value.end);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(collect);
        else if (value && typeof value === 'object') collect(value);
    }
}
collect(acorn.parse(source, { ecmaVersion: 2022 }));
assert.ok(detector);

function detect(style, variations = 'normal') {
    const properties = { 'font-style': style, 'font-variation-settings': variations, 'font-weight': '400', 'font-stretch': '100%' };
    const context = vm.createContext({ window: { getComputedStyle: () => ({ getPropertyValue: name => properties[name] || '' }) } });
    return JSON.parse(vm.runInContext(`JSON.stringify((${detector}).call({ element: [{}] }))`, context));
}

test('WhatFont converts CSS oblique angles to OpenType slant in both directions', () => {
    assert.deepEqual(detect('oblique 10deg'), { slnt: -10 });
    assert.deepEqual(detect('oblique -8deg'), { slnt: 8 });
});

test('WhatFont preserves explicit slant and upright italic-axis overrides', () => {
    assert.deepEqual(detect('italic', '"slnt" -5, "ital" 0'), { slnt: -5, ital: 0 });
    assert.deepEqual(detect('oblique 10deg', '"slnt" -3'), { slnt: -3 });
});

function display(weight, wght, range, style = 'normal') {
    const info = {
        weight: String(weight), style,
        variableAxes: { wght: wght ?? weight },
        explicitAxisTags: wght == null ? [] : ['wght']
    };
    return JSON.parse(vm.runInNewContext(`JSON.stringify((${weightDisplay}).call(info, range))`, { info, range }));
}

test('WhatFont distinguishes CSS weights from verified explicit overrides', () => {
    assert.deepEqual(display(700, 400, [100, 900], 'italic'), {
        variant: '400 italic', label: 'Explicit wght', value: 400, note: 'Overrides CSS font-weight 700'
    });
    assert.deepEqual(display(400, 400, [100, 900]), {
        variant: '400', label: 'Explicit wght', value: 400, note: ''
    });
    for (const weight of [437, 700]) {
        assert.deepEqual(display(weight), {
            variant: String(weight), label: 'CSS font-weight', value: String(weight), note: ''
        });
    }
});

test('WhatFont keeps CSS weight for unverified or unsupported wght and preserves requested values when clamped', () => {
    assert.deepEqual(display(700, 400), {
        variant: '700', label: 'Explicit wght', value: 400, note: 'CSS font-weight 700'
    });
    for (const [requested, limit] of [[0, 100], [1000, 900]]) {
        const result = display(400, requested, [100, 900]);
        assert.equal(result.variant, String(limit));
        assert.equal(result.value, requested);
        assert.ok(result.note.includes('Clamped to ' + limit));
    }
});
