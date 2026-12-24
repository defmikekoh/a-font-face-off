const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs } = require('../scripts/android-firefox-inspect');
const { mobilePreferences, restoreNormalProfile } = require('../scripts/android-firefox-normal-profile');

const target = ['--serial', 'test-phone', '--package', 'org.mozilla.fenix'];

test('ordinary reset restores normal Fenix but leaves temporary roulette state unseeded', () => {
    const args = parseArgs([...target, '--allow-clear-package-data']);
    assert.equal(args.seedNormalProfile, true);
    assert.equal(args.seedSubstackRoulette, false);
    assert.equal(args.restoreNormalProfileOnly, false);
});

test('normal-profile-only restoration does not require reset authorization', () => {
    const args = parseArgs([...target, '--restore-normal-profile-only']);
    assert.equal(args.restoreNormalProfileOnly, true);
    assert.equal(args.allowClearPackageData, false);
});

test('temporary seeding and normal-profile restoration have independent controls', () => {
    const args = parseArgs([...target, '--allow-clear-package-data', '--seed-substack-roulette', '--skip-normal-profile-seed']);
    assert.equal(args.seedSubstackRoulette, true);
    assert.equal(args.seedNormalProfile, false);
});

test('no-addon and explicit opt-out restoration never touch the device', async () => {
    for (const overrides of [{ skipAddon: true }, { seedNormalProfile: false }]) {
        const report = {};
        await restoreNormalProfile({ seedNormalProfile: true, ...overrides }, report, () => {
            assert.fail('Skipped restoration must not execute ADB');
        });
        assert.equal(report.normalProfileSeed.skipped, true);
    }
});

test('existing GeckoView config is rejected before device mutations', async () => {
    const args = parseArgs([...target, '--restore-normal-profile-only']);
    // Use an existing source file: only existence is checked before conflict detection.
    args.xpiPath = __filename;
    const calls = [];
    await assert.rejects(restoreNormalProfile(args, {}, (serial, command) => {
        calls.push(command);
        return 'org.mozilla.fenix-geckoview-config.yaml';
    }), /Refusing to replace existing/);
    assert.deepEqual(calls, [['shell', 'ls', '/data/local/tmp']]);
});

test('Nightly mobile default preserves other DataStore entries and is idempotent', () => {
    const other = Buffer.from('0a090a0361626312020801', 'hex');
    const seeded = mobilePreferences(other);
    assert.deepEqual(seeded.subarray(0, other.length), other);
    assert.equal(seeded.subarray(other.length).toString('hex'),
        '0a1c0a16' + Buffer.from('desktop_browsing_key_2').toString('hex') + '12020800');
    assert.deepEqual(mobilePreferences(seeded), seeded);
    assert.deepEqual(mobilePreferences([]), seeded.subarray(other.length));
    seeded[seeded.length - 1] = 1;
    assert.throws(() => mobilePreferences(seeded), /existing desktop browsing preference/);
});
