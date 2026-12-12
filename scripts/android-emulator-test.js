#!/usr/bin/env node

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { loadTargets } = require('./android-test-targets');

const ROOT_DIR = path.resolve(__dirname, '..');
const { targets, defaultEmulator } = loadTargets();
const avd = process.argv.includes('--pixel') || !defaultEmulator
    ? 'AFFO_Pixel_API36' : targets[defaultEmulator].avdName;
const serial = { AFFO_Pixel_API36: 'emulator-5554', AFFO_S23_Ultra_API36: 'emulator-5556' }[avd];
assert.ok(serial, 'The emulator suite targets only the AFFO Pixel and S23 API 36 AVDs');
assert.equal(process.env.AFFO_ANDROID_EMULATOR_SERIAL || serial, serial, `The emulator suite targets ${avd} on ${serial}`);
const target = Object.values(targets).find(item => item.serial === serial);
assert.equal(target?.avdName, avd, 'The emulator suite targets the configured AVD only');
assert.equal(target.androidVersion, '16', 'The emulator suite targets Android 16 only');
const packageName = process.env.AFFO_ANDROID_EMULATOR_PACKAGE || 'org.mozilla.fenix';
assert.equal(packageName, 'org.mozilla.fenix', 'The emulator suite targets Firefox Nightly');
const reportPath = path.join(ROOT_DIR, 'ztemp', 'android-emulator-smoke.json');
const url = 'https://www.thedeepview.com/articles/for-ai-builders-pixel-11-pro-fold-is-the-phone-to-beat';

const inspectorArgs = [
    'scripts/android-firefox-inspect.js',
    '--serial', serial,
    '--package', packageName,
    '--allow-clear-package-data',
    '--wait-complete',
    '--skip-bookmarks',
    '--url', url,
    '--expect-affo',
    '--test-line-change',
    '--settle', '5000',
    '--selector', 'article',
    '--selector', '#affo-left-toolbar-iframe',
    '--out', reportPath,
];

const result = childProcess.spawnSync(process.execPath, inspectorArgs, {
    cwd: ROOT_DIR,
    env: { ...process.env, AFFO_ANDROID_ALLOW_UNAPPROVED_TARGET: '0' },
    encoding: 'utf8',
    stdio: 'inherit',
});

if (result.error) throw result.error;
assert.equal(result.status, 0, 'Android inspector should complete successfully');

const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
assert.equal(report.devicePreflight.androidVersion, '16', 'Emulator must run Android 16/API 36');
assert.match(report.devicePreflight.packagePath, /org\.mozilla\.fenix/, 'Firefox Nightly must be installed');
assert.equal(report.addonInstall.success, true, 'AFFO XPI must install on the emulator');
assert.equal(report.documentReadyState, 'complete', 'DeepView must reach document ready');
assert.equal(report.inspection.affo.pageInfo.href, report.inspection.url, 'AFFO must answer on the DeepView article');
assert.equal(report.lineChange.pageInfo.ok, true, 'AFFO must answer on the controlled font fixture');

const article = report.inspection.selectors.find((item) => item.selector === 'article');
const toolbar = report.inspection.selectors.find((item) => item.selector === '#affo-left-toolbar-iframe');
assert.equal(article && article.found, true, 'DeepView article must be present');
assert.equal(toolbar && toolbar.found, true, 'AFFO toolbar iframe must be present');
assert.equal(toolbar.computedStyle.visibility, 'visible', 'AFFO toolbar iframe must be visible');
assert.equal(toolbar.computedStyle.display, 'block', 'AFFO toolbar iframe must be displayed');

console.log(`Android emulator smoke test passed: ${serial} / ${packageName}`);
