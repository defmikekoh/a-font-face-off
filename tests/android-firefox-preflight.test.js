const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const scratch = path.join(root, 'ztemp');

test('Android inspector rejects out-of-scope identities before changing device state', t => {
    fs.mkdirSync(scratch, { recursive: true });
    const dir = fs.mkdtempSync(path.join(scratch, 'preflight-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const targetsFile = path.join(dir, 'targets.json');
    const permissions = {
        browsers: {
            firefoxNightly: 'org.mozilla.fenix',
            edgeCanary: 'com.microsoft.emmx.canary',
            vivaldiSnapshot: 'com.vivaldi.browser.snapshot',
        },
        approvedOperations: ['firefox-profile-reset'],
    };
    fs.writeFileSync(targetsFile, JSON.stringify({
        targets: {
            phone: { ...permissions, serial: 'test-phone', androidVersion: '12' },
            tablet: { ...permissions, serial: 'test-tablet', androidVersion: '15' },
            emulator: { ...permissions, serial: 'emulator-5556', avdName: 'AFFO_S23_Ultra_API36', androidVersion: '16' },
        },
    }));
    const { isApprovedFirefoxReset } = require('../scripts/android-test-targets');
    assert.equal(isApprovedFirefoxReset(permissions, 'org.mozilla.fenix', '0', null, '12'), true);
    // Only the read-only commands needed to establish identity are available.
    fs.writeFileSync(path.join(dir, 'adb'), `#!/bin/sh
shift 2
case "$*" in
    get-state) echo device ;;
    'shell am get-current-user') echo "$TEST_USER" ;;
    'emu avd name') echo "$TEST_AVD"; echo OK ;;
    'shell getprop ro.build.version.release') echo "$TEST_VERSION" ;;
    *) echo "Unexpected ADB operation: $*" >&2; exit 2 ;;
esac
`, { mode: 0o755 });

    for (const [serial, pkg, user, avd, version] of [
        ['emulator-5556', 'org.mozilla.fenix', '0', 'Another_AVD', '16'],
        ['emulator-5556', 'org.mozilla.fenix', '0', 'AFFO_S23_Ultra_API36', '15'],
        ['test-phone', 'org.mozilla.fenix', '10', '', '12'],
        ['test-tablet', 'org.mozilla.firefox', '0', '', '15'],
        ['test-phone', 'com.microsoft.emmx.canary', '0', '', '12'],
        ['test-phone', 'com.vivaldi.browser.snapshot', '0', '', '12'],
        ['unknown', 'org.mozilla.fenix', '0', '', '16'],
    ]) {
        const result = spawnSync(process.execPath, [
            'scripts/android-firefox-inspect.js', '--serial', serial, '--package', pkg,
            '--allow-clear-package-data', '--skip-bookmarks',
        ], {
            cwd: root, encoding: 'utf8',
            env: { ...process.env, PATH: dir, AFFO_ANDROID_TARGETS: targetsFile, AFFO_ANDROID_ALLOW_UNAPPROVED_TARGET: '0',
                TEST_USER: user, TEST_AVD: avd, TEST_VERSION: version, AFFO_ANDROID_OUT: '' },
        });
        assert.equal(result.status, 1, result.stderr);
        const report = JSON.parse(result.stdout);
        assert.match(report.error, /Target outside standing approval/);
        assert.equal(report.addonInstall, undefined);
    }
});

test('the emulator runner refuses target overrides before launching its inspector', () => {
    for (const override of [
        { AFFO_ANDROID_EMULATOR_SERIAL: 'test-phone' },
        { AFFO_ANDROID_EMULATOR_PACKAGE: 'org.mozilla.firefox' },
    ]) {
        const result = spawnSync(process.execPath, ['scripts/android-emulator-test.js'], {
            cwd: root, encoding: 'utf8',
            env: { ...process.env, PATH: '', AFFO_ANDROID_ALLOW_UNAPPROVED_TARGET: '1', ...override },
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /The emulator suite targets/);
    }
});

test('default emulator is pinned, with explicit alias and serial taking precedence', t => {
    fs.mkdirSync(scratch, { recursive: true });
    const dir = fs.mkdtempSync(path.join(scratch, 'default-avd-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'targets.json');
    const config = {
        defaultEmulator: 's23',
        targets: {
            s23: { serial: 'emulator-5556', avdName: 'AFFO_S23_Ultra_API36', androidVersion: '16' },
            alternate: { serial: 'emulator-5580', avdName: 'Mock_AVD', androidVersion: '16' },
            phone: { serial: 'physical', androidVersion: '17' },
        },
    };
    fs.writeFileSync(file, JSON.stringify(config));
    fs.writeFileSync(path.join(dir, 'adb'), `#!/bin/sh
case "$*" in
    *get-state) echo device ;;
    *get-current-user) echo 0 ;;
    *'emu avd name') echo Wrong_AVD ;;
    *ro.build.version.release) echo 16 ;;
    *) echo "Unexpected ADB command: $*" >&2; exit 2 ;;
esac
`, { mode: 0o755 });
    for (const [args, serial] of [
        [[], 'emulator-5556'],
        [['--target', 'alternate'], 'emulator-5580'],
        [['--serial', 'emulator-5580'], 'emulator-5580'],
    ]) {
        const result = spawnSync(process.execPath, [
            'scripts/android-firefox-inspect.js', '--preflight-only', '--package', 'org.mozilla.fenix', ...args,
        ], { cwd: root, encoding: 'utf8', env: { PATH: dir, AFFO_ANDROID_TARGETS: file } });
        const report = JSON.parse(result.stdout);
        assert.equal(report.requested.serial, serial);
        assert.match(report.error, /Target outside standing approval/);
    }
    const { loadTargets } = require('../scripts/android-test-targets');
    for (const defaultEmulator of ['phone', 'missing']) {
        fs.writeFileSync(file, JSON.stringify({ ...config, defaultEmulator }));
        assert.throws(() => loadTargets(file), /Invalid defaultEmulator/);
    }
});
