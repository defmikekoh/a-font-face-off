const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { Event, EventTarget } = globalThis;
const fs = require('node:fs');

function toolbar(id = 'faceoff-button') {
    const buttons = new Map();
    const actions = [];
    const timers = new Set();
    const document = new EventTarget();
    document.getElementById = id => {
        if (!buttons.has(id)) buttons.set(id, Object.assign(new EventTarget(), {
            style: {}, classList: { add() {}, remove() {}, toggle() {} },
            appendChild() {}, blur() {}, querySelectorAll: () => []
        }));
        return buttons.get(id);
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/left-toolbar-iframe.js'), 'utf8'), {
        document, window: new EventTarget(), navigator: { userAgent: 'Android Firefox/158' },
        browser: { storage: { local: { get: async () => ({}) } } },
        parent: { postMessage: message => actions.push(message.type) },
        setTimeout(fn, delay) {
            if (delay === 500) timers.add(fn);
            else fn();
            return fn;
        },
        clearTimeout: fn => timers.delete(fn)
    });
    document.dispatchEvent(new Event('DOMContentLoaded'));
    const button = document.getElementById(id);
    function touch(type, x = 0, y = 0) {
        const point = { clientX: x, clientY: y };
        button.dispatchEvent(Object.assign(new Event('touch' + type), {
            touches: ['start', 'move'].includes(type) ? [point] : [], changedTouches: [point]
        }));
    }
    function hold() {
        for (const fn of timers) {
            timers.delete(fn);
            fn();
        }
    }
    return { actions, touch, hold, button };
}

test('mask tap, hold and slow swipe each perform one action', () => {
    const { actions, touch, hold } = toolbar();
    touch('start');
    touch('end', 3, 2);
    touch('start');
    hold();
    touch('end', 75);
    assert.deepEqual(actions, ['showQuickPickMenu', 'openPopup']);
    touch('start');
    touch('move', 20);
    hold();
    touch('move', 60, 15);
    assert.equal(actions.length, 2);
    touch('end', 60, 15);
    assert.deepEqual(actions, ['showQuickPickMenu', 'openPopup', 'openPopup']);
});

test('mask ignores short drags, vertical scrolling, reversed swipes and cancellation', () => {
    const { actions, touch, hold } = toolbar();
    for (const [x, y, endX] of [[35, 0, 35], [5, 50, 100], [65, 0, 3], [-15, 0, 60]]) {
        touch('start');
        touch('move', x, y);
        hold();
        touch('end', endX, y);
    }
    touch('start');
    touch('move', 70);
    touch('cancel');
    hold();
    assert.deepEqual(actions, []);
});

for (const [id, action] of [['hide-toolbar-button', 'hideToolbar'], ['close-tab-button', 'closeTab']]) {
    test(id + ' ignores holds and accepts subsequent taps and clicks', () => {
        const { actions, touch, hold, button } = toolbar(id);
        touch('start');
        hold();
        touch('end');
        button.dispatchEvent(new Event('click'));
        assert.deepEqual(actions, []);

        touch('start');
        touch('end');
        button.dispatchEvent(new Event('click'));
        assert.deepEqual(actions, [action]);

        button.dispatchEvent(new Event('mousedown'));
        hold();
        button.dispatchEvent(new Event('mouseup'));
        button.dispatchEvent(new Event('click'));
        assert.deepEqual(actions, [action]);

        button.dispatchEvent(new Event('mousedown'));
        button.dispatchEvent(new Event('mouseup'));
        button.dispatchEvent(new Event('click'));
        assert.deepEqual(actions, [action, action]);
    });
}
