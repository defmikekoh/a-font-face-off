const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parse, definitions, detectedAxes, warnings } = require('../src/axis-overrides');

const weight = { tag: 'wght', min: 100, max: 900, defaultValue: 400 };
const grade = { tag: 'GRAD', min: -1.5, max: 1, defaultValue: 0 };
const detected = { axes: ['wght'], ranges: { wght: [100, 900] }, defaults: { wght: 400 } };

test('empty drafts and saved empty overrides have no implicit defaults', () => {
    assert.deepEqual(parse('  '), {});
    assert.deepEqual(Object.keys(definitions(parse('{}'))), []);
    assert.deepEqual(Object.keys(definitions(undefined)), []);
});

test('override JSON requires unique four-character tags and finite ordered bounds', () => {
    const read = list => parse(JSON.stringify({ Example: list }));
    for (const tag of ['', 'abc', 'abcde', '    ', 'åBCD', 'te"t', 'te\\t', 1234]) {
        assert.throws(() => read([{ ...grade, tag }]), /four-character/);
    }
    assert.throws(() => read([weight, weight]), /twice/);
    assert.throws(() => read([null]), /four-character/);
    assert.throws(() => read([{ ...weight, min: 900 }]), /min below max/);
    assert.throws(() => read([{ ...weight, max: 99 }]), /min below max/);
    for (const defaultValue of [99, 901, '100', null]) assert.throws(() => read([{ ...weight, defaultValue }]), /defaultValue/);
    assert.throws(() => parse('{"X":[{"tag":"wght","min":0,"max":1e999,"defaultValue":0}]}'), /finite/);
    assert.throws(() => parse('{" ":[]}'), /family name/);
    assert.throws(() => parse('[]'), /JSON object/);
    assert.throws(() => read({}), /array/);
    const axes = [grade, { ...grade, tag: 'grad' }, { ...weight, tag: 'SZP1', defaultValue: 900 }];
    assert.deepEqual(read(axes), { Example: axes });
});

test('invalid legacy rows do not remove usable overrides or mutate the stored document', () => {
    const data = { Example: [null, weight, { ...grade, max: -4 }, grade] };
    const def = definitions(data).Example;
    assert.deepEqual(def.axes, ['wght', 'GRAD']);
    assert.deepEqual(def.ranges.GRAD, [-1.5, 1]);
    assert.equal(data.Example.length, 4);
    assert.deepEqual(detectedAxes(detected), [weight]);
});

test('warns on absent tags or extended bounds only when detection is available', () => {
    assert.deepEqual(warnings('Test', [grade], undefined), []);
    assert.deepEqual(warnings('Test', [{ ...weight, min: 300, defaultValue: 450 }], detected), []);
    const messages = warnings('Test', [grade, { ...weight, max: 950 }], detected);
    assert.match(messages[0], /Test.*GRAD.*not detected/);
    assert.match(messages[1], /Test.*wght.*100–900/);
    assert.equal(warnings('Test', [weight], { axes: [], ranges: {} }).length, 1);
});
