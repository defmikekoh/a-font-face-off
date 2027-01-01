'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { installedFolder } = require('../scripts/update-vivaldi');

const tree = '/SAF/com.android.externalstorage.documents/tree/';
const info = {
    id: 'a'.repeat(32), name: 'A Font Face-off', location: 'UNPACKED', state: 'ENABLED',
    path: tree + 'primary%3ADownload%2Fdev%2Faffo-mv3'
};

test('Snapshot updates follow the installed Android folder', () => {
    assert.equal(installedFolder(info), '/sdcard/Download/dev/affo-mv3');
});

test('Snapshot rejects unrelated, packed, disabled or invalid extensions', () => {
    for (const change of [{name:'Other'}, {location:'FROM_STORE'}, {state:'DISABLED'}, {id:'invalid'}]) {
        assert.throws(() => installedFolder({...info, ...change}), /enabled unpacked/);
    }
});

test('Snapshot rejects shared roots, traversal, shell syntax and unrelated storage providers', () => {
    for (const path of [tree + 'primary%3ADownload', tree + 'primary:Download/../other',
        tree + 'primary:Download/foo;bar', tree + 'primary:Documents/foo', '/sdcard/Download/foo']) {
        assert.throws(() => installedFolder({...info, path}), /folder|directory/);
    }
});
