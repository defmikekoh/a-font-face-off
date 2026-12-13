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
