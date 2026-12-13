const { test } = require('node:test');
const assert = require('node:assert/strict');
const { splitFamilies } = require('../src/font-catalog');

test('catalog keeps distinct faces in order and isolates embedded sources by family', () => {
    const regular = '@font-face { font-family: "A Test"; src: url(data:font/woff2;base64,AA==); }';
    const other = '@font-face { font-family: Other; src: url(regular.woff2); }';
    const bold = "@font-face { font-family: 'A Test'; font-weight: 700; src: url(bold.woff2); }";
    const families = splitFamilies(regular + other + bold);
    assert.deepEqual([...families], [['A Test', [regular, bold]], ['Other', [other]]]);
});

test('packaged discovery matches every exact starter and pinned family definition', () => {
    const { createHash } = require('node:crypto');
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const index = require('../src/data/bundled-axes.json');
    for (const file of ['custom-fonts-starter.css', 'sil-fonts.css']) {
        const css = readFileSync(join(__dirname, '../src', file), 'utf8');
        for (const [name, rules] of splitFamilies(css)) {
            const hash = createHash('sha256').update(rules.join('\n')).digest('hex');
            assert.equal(index[name]?.hash, hash, name + ' needs npm run fonts:bundled-axes');
            assert.equal(index[name].files, rules.length);
            assert.ok(Array.isArray(index[name].metadata.axes));
        }
    }
});
