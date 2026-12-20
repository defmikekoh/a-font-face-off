const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/font-detection.js'), 'utf8');
function fixture(...faces) {
    const fonts = new Set(faces.map(([family, unicodeRange]) => ({ family, unicodeRange })));
    const context = vm.createContext({ document: { fonts } });
    vm.runInContext(source, context);
    return { fonts, detection: context.AFFOFontDetection };
}

test('only specialized coverage across every face allows automatic skipping', () => {
    const { fonts, detection } = fixture(
        ['"XEmojiOverrides"', 'U+1F52B, U+1F1EE, U+1F1F7'],
        ['Icons', 'U+E000-F8FF'], ['icons', 'U+F0000-FFFFD'],
        ['TwitterChirp', 'U+0-FF'], ['TwitterChirp', 'U+1F52B'],
        ['Arabic', 'U+0600-06FF'], ['Math', 'U+2200-22FF'],
        ['Unknown'], ['Broad', 'U+0-10FFFF']
    );
    const stack = 'XEmojiOverrides, Icons, TwitterChirp, Arial';
    assert.equal(detection.resolve(stack).name, 'TwitterChirp');
    assert.equal(detection.resolve('Icons').name, '');
    for (const family of ['Arabic', 'Math', 'Unknown', 'Broad', 'Local Emoji']) {
        assert.equal(detection.resolve(family + ', Arial').name, family);
    }
    fonts.add({ family: 'ICONS', unicodeRange: 'U+3040-309F' });
    assert.equal(detection.resolve(stack).name, 'Icons');
});

test('manual skips only advance past leading families and preserve CSS tokens', () => {
    const { detection } = fixture();
    const stack = '"A, B", "A\\"B", Georgia, Arial, serif';
    assert.equal(detection.resolve(stack).name, 'A, B');
    detection.setIgnored([' a, b ', 'A"B', 'Arial']);
    const result = detection.resolve(stack);
    assert.equal(result.name, 'Georgia');
    assert.equal(result.index, 2);
    assert.equal(result.tokens.join(', '), stack);
    detection.setIgnored([]);
    assert.equal(detection.resolve(stack).name, 'A, B');
});

test('WhatFont guesses the resolved family if canvas comparisons are inconclusive', () => {
    const { detection } = fixture(['Override', 'U+1F1E6-1F1FF']);
    detection.setIgnored(['Custom']);
    const code = fs.readFileSync(require.resolve('../src/whatfont_core.js'), 'utf8');
    function method(name) {
        const start = code.indexOf('        ' + name + ': function()');
        return code.slice(start, code.indexOf('\n        },', start)) + '\n},';
    }
    const methods = method('detect') + method('getCurrentFont');
    const info = vm.runInNewContext('({' + methods + '})', {
        AFFOFontDetection: detection, defaultFont: 'serif', $: { extend: Object.assign },
        TestCanvas: class { isEqual() { return false; } }
    });
    info.detectBasicCSS = () => { info.fonts = 'Override, Custom, TwitterChirp, Arial'; };
    info.detect();
    assert.equal(info.current, 'TwitterChirp');
    assert.equal(info.stack.join(', '), info.fonts);
});
