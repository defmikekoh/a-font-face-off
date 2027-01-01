#!/usr/bin/env node
'use strict';
/* global fetch, AbortSignal */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { loadTargets, resolveTarget } = require('./android-test-targets');
const { connect, until } = require('./chromium-smoke');

const snapshot = 'com.vivaldi.browser.snapshot';
const build = path.resolve(__dirname, '../ztemp/chromium-mv3-src');
const name = 'A Font Face-off';

function installedFolder(info) {
    if (info.name !== name || info.location !== 'UNPACKED' || info.state !== 'ENABLED' ||
        !/^[a-p]{32}$/.test(info.id)) {
        throw new Error('Expected an enabled unpacked A Font Face-off installation.');
    }
    const tree = '/SAF/com.android.externalstorage.documents/tree/';
    if (!info.path?.startsWith(tree)) throw new Error('Expected an Android storage folder.');
    const document = decodeURIComponent(info.path.slice(tree.length));
    if (!/^primary:Download\/[\w.-]+(?:\/[\w.-]+)*$/.test(document) ||
        document.split('/').some(part => part === '.' || part === '..')) {
        throw new Error('Expected a dedicated extension directory under Download.');
    }
    return document.replace('primary:', '/sdcard/');
}

async function update(endpoint, browserUrl, adb, manifest) {
    const browser = await connect(browserUrl);
    let targetId;
    let manager;
    try {
        // A restored background tab may be suspended. Use a fresh manager and
        // only close the tab created here.
        ({ targetId } = await browser.send('Target.createTarget', { url: 'vivaldi://extensions/' }));
        const page = await until(async () => {
            const pages = await (await fetch(endpoint + '/json')).json();
            return pages.find(p => p.id === targetId && /^(vivaldi|chrome):\/\/extensions\//.test(p.url));
        }, 'Snapshot extension manager');
        manager = await connect(page.webSocketDebuggerUrl);
        await until(() => manager.evaluate('!!globalThis.chrome?.developerPrivate'), 'developerPrivate');
        const matches = await manager.evaluate(`chrome.developerPrivate.getExtensionsInfo()
            .then(items => items.filter(item => item.name === ${JSON.stringify(name)}))`);
        if (matches.length !== 1) throw new Error('Load exactly one unpacked AFFO in Vivaldi Snapshot first.');
        const [info] = matches;
        const folder = installedFolder(info);
        const existing = JSON.parse(adb('shell', 'cat', folder + '/manifest.json'));
        if (existing.name !== name) throw new Error('The installed directory does not contain AFFO.');
        console.log(`Pushing ${build} to ${folder}`);
        adb('push', build + '/.', folder);
        await manager.evaluate(`chrome.developerPrivate.reload("${info.id}", {failQuietly:true})`);
        const current = await until(() => manager.evaluate(`chrome.developerPrivate.getExtensionsInfo()
            .then(items => items.find(item => item.id === "${info.id}" && item.state === "ENABLED"))`),
            'AFFO to be enabled after reload');
        if (installedFolder(current) !== folder || current.version !== manifest.version || current.manifestErrors.length) {
            throw new Error('Reloaded extension failed folder, version or manifest verification.');
        }
        console.log(`Reloaded ${name} ${current.version} in Vivaldi Snapshot (${current.id}).`);
    } finally {
        manager?.close();
        try {
            if (targetId) await browser.send('Target.closeTarget', { targetId });
        } finally {
            browser.close();
        }
    }
}

async function main() {
    const { values } = parseArgs({ options: { target: { type: 'string', default: 'note10' } } });
    const { target, alias } = resolveTarget(loadTargets().targets, { alias: values.target });
    if (!target.serial || target.browsers?.vivaldiSnapshot !== snapshot ||
        !target.approvedOperations?.includes('extension-install-reload-removal')) {
        throw new Error('Check the Vivaldi Snapshot target and extension permissions in android-targets.json.');
    }
    const file = path.join(build, 'manifest.json');
    if (!fs.existsSync(file)) throw new Error('Run npm run build:chromium first.');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (manifest.name !== name || !manifest.background?.service_worker) throw new Error('Invalid AFFO Chromium build.');
    const adb = (...args) => execFileSync('adb', ['-s', target.serial, ...args],
        { encoding: 'utf8', stdio: 'pipe', timeout: 60000, maxBuffer: 8388608 }).trim();
    if (adb('shell', 'am', 'get-current-user') !== '0' ||
        adb('shell', 'getprop', 'ro.build.version.release') !== target.androidVersion ||
        (target.avdName && adb('emu', 'avd', 'name').split(/\r?\n/)[0] !== target.avdName)) {
        throw new Error('Android user or device does not match the configured target.');
    }
    try {
        if (alias === 'note10') {
            adb('shell', 'svc', 'power', 'stayon', 'usb');
            adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
            adb('shell', 'wm', 'dismiss-keyguard');
        }
        adb('shell', 'monkey', '-p', snapshot, '-c', 'android.intent.category.LAUNCHER', '1');
        const pid = adb('shell', 'pidof', snapshot);
        const sockets = await until(() => {
            const entries = adb('shell', 'cat', '/proc/net/unix').split(/\s+/);
            const found = ['chrome_devtools_remote_' + pid, 'chrome_devtools_remote']
                .filter(socket => entries.includes('@' + socket));
            return found.length && found;
        }, 'Vivaldi Snapshot debugging socket', 10000);
        for (const socket of sockets) {
            const port = adb('forward', 'tcp:0', 'localabstract:' + socket);
            try {
                const endpoint = 'http://127.0.0.1:' + port;
                const version = await (await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(5000) })).json();
                if (version['Android-Package'] !== snapshot) continue;
                await update(endpoint, version.webSocketDebuggerUrl, adb, manifest);
                return;
            } finally {
                adb('forward', '--remove', 'tcp:' + port);
            }
        }
        throw new Error('No Vivaldi Snapshot debugging socket found. Open Snapshot and retry.');
    } finally {
        if (alias === 'note10') {
            adb('shell', 'settings', 'put', 'global', 'stay_on_while_plugged_in', '0');
            if (adb('shell', 'settings', 'get', 'global', 'stay_on_while_plugged_in') !== '0') {
                throw new Error('Could not disable USB stay-awake.');
            }
        }
    }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { installedFolder };
