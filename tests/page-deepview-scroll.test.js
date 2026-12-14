const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/page-deepview-scroll.js'), 'utf8');

function setup() {
    const calls = [];
    const original = (...args) => calls.push(args);
    const location = { pathname: '/articles/example' };
    const window = {
        scrollY: 1400, scrollTo: original,
        removeEventListener(type) { delete this[type]; },
        addEventListener(type, callback) { this[type] = callback; }
    };
    vm.runInNewContext(source, { window, location, document: { readyState: 'loading' }, clearTimeout() {}, setTimeout(fn) { window.timeout = fn; } });
    return { window, location, calls, original };
}

test('Deep View ignores repeated empty menu restores while preserving navigation', () => {
    const { window, location, calls } = setup();
    for (let i = 0; i < 4; i++) window.scrollTo(0, -parseInt('0', 10));
    assert.deepEqual(calls, []);
    window.scrollTo(0, 0);
    window.scrollTo(0, 380);
    window.scrollTo({ top: 0 });
    location.pathname = '/articles/next';
    window.scrollTo(0, -0);
    assert.deepEqual(calls, [[0, 0], [0, 380], [{ top: 0 }], [0, -0]]);
});

test('Deep View releases the guard on load or timeout and preserves later wrappers', () => {
    for (const event of ['load', 'timeout']) {
        const { window, original } = setup();
        window[event]();
        assert.equal(window.scrollTo, original);
    }
    const { window, calls } = setup();
    const guarded = window.scrollTo;
    const replacement = (...args) => guarded(...args);
    window.scrollTo = replacement;
    window.scrollTo(0, -0);
    assert.deepEqual(calls, []);
    window.load();
    window.scrollTo(0, -0);
    assert.deepEqual(calls, [[0, -0]]);
    assert.equal(window.scrollTo, replacement);
});
