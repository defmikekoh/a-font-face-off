const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AFFOSroulette = require('../src/sroulette-utils.js');

function readBackgroundSource(extra = '') {
    const blockJavascriptUtilsPath = path.join(__dirname, '..', 'src', 'block-javascript-utils.js');
    const runtimeSourcePath = path.join(__dirname, '..', 'src', 'background-font-runtime.js');
    const backgroundSourcePath = path.join(__dirname, '..', 'src', 'background.js');
    return fs.readFileSync(blockJavascriptUtilsPath, 'utf8') + '\n' + fs.readFileSync(runtimeSourcePath, 'utf8') + '\n' + fs.readFileSync(backgroundSourcePath, 'utf8') + extra;
}

function createStorageStub(seed = {}, { asyncOnChanged = false } = {}) {
    const data = { ...seed };
    const onChangedListeners = [];

    const clone = (value) => {
        if (value === undefined) return undefined;
        return JSON.parse(JSON.stringify(value));
    };

    // When asyncOnChanged is set, listeners fire after set()/remove() resolve
    // (a microtask later) instead of synchronously within the call. This models
    // the real browser race where the "are we writing?" window has already closed
    // by the time onChanged is dispatched.
    const dispatchChanges = (changes) => {
        const run = async () => {
            for (const listener of onChangedListeners) {
                try {
                    await listener(changes, 'local');
                } catch (_e) { /* listener errors are non-fatal */ }
            }
        };
        if (asyncOnChanged) {
            setTimeout(run, 0);
            return Promise.resolve();
        }
        return run();
    };

    const local = {
        async get(keys) {
            if (keys === undefined || keys === null) return clone(data);
            if (typeof keys === 'string') return { [keys]: clone(data[keys]) };
            if (Array.isArray(keys)) {
                const out = {};
                for (const key of keys) out[key] = clone(data[key]);
                return out;
            }
            if (typeof keys === 'object') {
                const out = {};
                for (const [key, fallback] of Object.entries(keys)) {
                    out[key] = key in data ? clone(data[key]) : clone(fallback);
                }
                return out;
            }
            return {};
        },
        async set(items) {
            const changes = {};
            for (const [key, newValueRaw] of Object.entries(items)) {
                const oldValue = clone(data[key]);
                const newValue = clone(newValueRaw);
                const changed = JSON.stringify(oldValue) !== JSON.stringify(newValue);
                data[key] = newValue;
                if (changed) {
                    changes[key] = { oldValue, newValue };
                }
            }
            if (Object.keys(changes).length > 0) {
                await dispatchChanges(changes);
            }
        },
        async remove(keys) {
            const arr = Array.isArray(keys) ? keys : [keys];
            const changes = {};
            for (const key of arr) {
                if (!(key in data)) continue;
                const oldValue = clone(data[key]);
                delete data[key];
                changes[key] = { oldValue, newValue: undefined };
            }
            if (Object.keys(changes).length > 0) {
                await dispatchChanges(changes);
            }
        }
    };

    return {
        data,
        local,
        onChanged: {
            addListener(listener) {
                onChangedListeners.push(listener);
            }
        }
    };
}

function createHarness({ localSeed, remoteManifest, remoteAppFiles, remoteFileInfo, asyncOnChanged = false }) {
    // Ensure sync backend is configured for GDrive in all test harnesses
    const seed = {
        affoSyncBackend: 'gdrive',
        affoGDriveTokens: { accessToken: 'test-token', refreshToken: 'test-refresh' },
        affoLegacySyncDataConsent: true,
        ...localSeed,
    };
    const storage = createStorageStub(seed, { asyncOnChanged });
    const calls = {
        put: [],
        delete: [],
    };
    let putCounter = 0;
    const parseOrRaw = (text) => {
        try {
            return JSON.parse(text);
        } catch (_e) {
            return text;
        }
    };
    const remote = {
        manifest: remoteManifest === null
            ? null
            : JSON.parse(JSON.stringify(remoteManifest || { version: 1, lastSync: 0, items: {} })),
        appFiles: JSON.parse(JSON.stringify(remoteAppFiles || {})),
        fileInfo: JSON.parse(JSON.stringify(remoteFileInfo || {})),
    };
    const remoteRevFromInfo = (info) => {
        if (!info || !info.id) return null;
        const version = String(info.version || '').trim();
        if (version && /^[0-9]+$/.test(version)) {
            return `${String(info.id)}:v${version}`;
        }
        if (!info.modifiedTime) return null;
        const ts = Date.parse(info.modifiedTime);
        if (!Number.isFinite(ts) || ts <= 0) return null;
        return `${String(info.id)}:${Math.floor(ts)}`;
    };
    const fileInfoKey = (folderId, name) => `${folderId}/${name}`;
    const getFallbackInfo = (folderId, name) => {
        const key = fileInfoKey(folderId, name);
        if (Object.prototype.hasOwnProperty.call(remote.fileInfo, key)) {
            return remote.fileInfo[key];
        }
        const hasAppFile = folderId === 'app-folder'
            && name !== 'sync-manifest.json'
            && Object.prototype.hasOwnProperty.call(remote.appFiles, name);
        if (!hasAppFile) return null;
        return {
            id: `${folderId}:${name}`,
            modifiedTime: '2026-01-01T00:00:00.000Z'
        };
    };
    const setFileInfo = (folderId, name) => {
        putCounter += 1;
        const key = fileInfoKey(folderId, name);
        remote.fileInfo[key] = {
            id: `${folderId}:${name}`,
            version: String(putCounter),
            modifiedTime: new Date(1700000000000 + putCounter).toISOString()
        };
        return remote.fileInfo[key];
    };

    const browserStub = {
        storage: {
            local: storage.local,
            onChanged: storage.onChanged,
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
            sendMessage() { return Promise.resolve(); },
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
        },
        alarms: {
            create() { return Promise.resolve(); },
            clear() { return Promise.resolve(); },
            onAlarm: { addListener() {} },
        },
        tabs: {
            query() { return Promise.resolve([]); },
            sendMessage() { return Promise.resolve(); },
            create() { return Promise.resolve({ id: 1 }); },
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); },
        },
        action: {
            openPopup() { return Promise.resolve(); },
        },
    };

    const context = vm.createContext({
        console,
        browser: browserStub,
        navigator: { onLine: true, userAgent: 'node-test' },
        fetch: async () => ({ ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        URLSearchParams,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        AFFOSroulette,
    });

    const source = readBackgroundSource('\n;globalThis.__affoTest = { runSync };');
    vm.runInContext(source, context, { filename: 'background.js' });

    context.isGDriveConfigured = async () => true;
    context.ensureAppFolder = async () => ({ appFolderId: 'app-folder' });
    context.findFile = async (name, folderId) => {
        const info = getFallbackInfo(folderId, name);
        if (!info) return null;
        return JSON.parse(JSON.stringify(info));
    };
    context.gdriveGetFile = async (name, folderId) => {
        if (folderId === 'app-folder' && name === 'sync-manifest.json') {
            if (remote.manifest === null) return { notFound: true };
            return { data: JSON.stringify(remote.manifest) };
        }
        if (folderId === 'app-folder' && Object.prototype.hasOwnProperty.call(remote.appFiles, name)) {
            const value = remote.appFiles[name];
            const info = getFallbackInfo(folderId, name);
            return {
                data: typeof value === 'string' ? value : JSON.stringify(value),
                remoteRev: remoteRevFromInfo(info)
            };
        }
        return { notFound: true };
    };
    context.gdrivePutFile = async (name, folderId, content, contentType) => {
        calls.put.push({ name, folderId, contentType, content });
        if (folderId === 'app-folder' && name === 'sync-manifest.json') {
            remote.manifest = JSON.parse(content);
        } else if (folderId === 'app-folder') {
            remote.appFiles[name] = contentType === 'application/json' ? parseOrRaw(content) : content;
        }
        const info = setFileInfo(folderId, name);
        return { id: info.id, remoteRev: remoteRevFromInfo(info) };
    };
    context.gdriveDeleteFile = async (name, folderId) => {
        calls.delete.push({ name, folderId });
        if (folderId === 'app-folder') {
            delete remote.appFiles[name];
        }
        delete remote.fileInfo[fileInfoKey(folderId, name)];
    };

    return {
        runSync: context.__affoTest.runSync,
        storageData: storage.data,
        calls,
        remote,
    };
}

function createWebDavHarness({
    localSeed,
    remoteFiles,
    remoteEtags,
    onPut,
    onGet,
    putEtagMode = 'strong',
    omitPutResponseEtag = false,
    asyncOnChanged = false,
    clock = Date,
}) {
    const seed = {
        affoSyncBackend: 'webdav',
        affoWebDavConfig: {
            serverUrl: 'https://dav.example/files/test',
            anonymous: true,
        },
        affoLegacySyncDataConsent: true,
        ...localSeed,
    };
    const storage = createStorageStub(seed, { asyncOnChanged });
    const calls = {
        put: [],
        get: [],
        notifications: [],
    };
    const remote = {
        files: JSON.parse(JSON.stringify(remoteFiles || {})),
        etags: { ...(remoteEtags || {}) },
    };
    let putCounter = 0;

    const serialize = (value) => typeof value === 'string' ? value : JSON.stringify(value);
    const parseOrRaw = (text) => {
        try {
            return JSON.parse(text);
        } catch (_e) {
            return text;
        }
    };
    const response = (status, { body = '', etag = null } = {}) => ({
        ok: status >= 200 && status < 300,
        status,
        headers: {
            get(name) {
                return String(name || '').toLowerCase() === 'etag' ? etag : null;
            },
        },
        async text() {
            return serialize(body);
        },
        async arrayBuffer() {
            return new ArrayBuffer(0);
        },
    });
    const fileNameFromUrl = (url) => {
        const pathname = new URL(url).pathname;
        const parts = pathname.split('/').filter(Boolean);
        return decodeURIComponent(parts[parts.length - 1] || '');
    };

    const browserStub = {
        storage: {
            local: storage.local,
            onChanged: storage.onChanged,
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
            sendMessage(message) { calls.notifications.push(message); return Promise.resolve(); },
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
        },
        alarms: {
            create() { return Promise.resolve(); },
            clear() { return Promise.resolve(); },
            onAlarm: { addListener() {} },
        },
        tabs: {
            query() { return Promise.resolve([]); },
            sendMessage() { return Promise.resolve(); },
            create() { return Promise.resolve({ id: 1 }); },
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); },
        },
        action: {
            openPopup() { return Promise.resolve(); },
        },
    };

    const context = vm.createContext({
        console,
        browser: browserStub,
        navigator: { onLine: true, userAgent: 'node-test' },
        fetch: async (url, options = {}) => {
            const method = String(options.method || 'GET').toUpperCase();
            if (method === 'MKCOL') return response(201);

            const name = fileNameFromUrl(url);
            if (method === 'GET') {
                calls.get.push({ name, url, cache: options.cache || null });
                if (typeof onGet === 'function') {
                    const override = await onGet({ name, remote, response, options });
                    if (override) return override;
                }
                if (!Object.prototype.hasOwnProperty.call(remote.files, name)) return response(404);
                return response(200, { body: remote.files[name], etag: remote.etags[name] || null });
            }
            if (method === 'PUT') {
                const headers = options.headers || {};
                const ifMatch = headers['If-Match'] || headers['if-match'] || null;
                const ifNoneMatch = headers['If-None-Match'] || null;
                calls.put.push({
                    name,
                    content: options.body,
                    contentType: headers['Content-Type'] || headers['content-type'] || null,
                    ifMatch,
                    ifNoneMatch,
                });
                if (typeof onPut === 'function') {
                    const override = await onPut({ name, ifMatch, ifNoneMatch, remote, response, options });
                    if (override) return override;
                }
                const currentEtag = remote.etags[name] || null;
                if (ifMatch && (/^W\//i.test(ifMatch) || ifMatch !== currentEtag)) return response(412);
                if (ifNoneMatch === '*' && Object.prototype.hasOwnProperty.call(remote.files, name)) return response(412);

                remote.files[name] = parseOrRaw(options.body);
                putCounter += 1;
                const nextEtag = `"${name}-put-${putCounter}"`;
                remote.etags[name] = putEtagMode === 'weak' ? `W/${nextEtag}` : nextEtag;
                return response(201, { etag: omitPutResponseEtag ? null : remote.etags[name] });
            }
            if (method === 'DELETE') {
                delete remote.files[name];
                delete remote.etags[name];
                return response(204);
            }
            return response(405);
        },
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        URLSearchParams,
        URL,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date: clock,
        AFFOSroulette,
    });

    const source = readBackgroundSource('\n;globalThis.__affoTest = { runSync, connectWebDav, flushMeta: () => syncMetaQueue };');
    vm.runInContext(source, context, { filename: 'background.js' });
    // Run each queued sync explicitly in these race tests for deterministic
    // assertions between attempts; real storage listeners still track edits.
    context.scheduleAutoSync = () => {};

    return {
        runSync: context.__affoTest.runSync,
        storageData: storage.data,
        calls,
        remote,
        connectWebDav: context.__affoTest.connectWebDav,
        async editLocal(values) {
            await storage.local.set(values);
            await new Promise((resolve) => setTimeout(resolve, 0));
            await context.__affoTest.flushMeta();
        },
    };
}

function createQueueHarness() {
    const storage = createStorageStub({
        affoSyncBackend: 'gdrive',
        affoGDriveTokens: { accessToken: 'access-token', refreshToken: 'refresh-token' },
        affoLegacySyncDataConsent: true
    });
    const notifications = [];

    const browserStub = {
        storage: {
            local: storage.local,
            onChanged: storage.onChanged,
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
            sendMessage(msg) {
                notifications.push(msg);
                return Promise.resolve();
            },
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
        },
        alarms: {
            create() { return Promise.resolve(); },
            clear() { return Promise.resolve(); },
            onAlarm: { addListener() {} },
        },
        tabs: {
            query() { return Promise.resolve([]); },
            sendMessage() { return Promise.resolve(); },
            create() { return Promise.resolve({ id: 1 }); },
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); },
        },
        action: {
            openPopup() { return Promise.resolve(); },
        },
    };

    const context = vm.createContext({
        console,
        browser: browserStub,
        navigator: { onLine: true, userAgent: 'node-test' },
        fetch: async () => ({ ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        URLSearchParams,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        AFFOSroulette,
    });

    const source = readBackgroundSource('\n;globalThis.__affoQueue = { enqueueSync };');
    vm.runInContext(source, context, { filename: 'background.js' });

    return {
        enqueueSync: context.__affoQueue.enqueueSync,
        notifications,
        setRunSync(fn) {
            context.runSync = fn;
        },
    };
}

function createSyncMetaHarness() {
    const storage = createStorageStub({
        affoSyncMeta: { lastSync: 0, items: {} }
    });

    const browserStub = {
        storage: {
            local: storage.local,
            onChanged: storage.onChanged,
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
            sendMessage() { return Promise.resolve(); },
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
        },
        alarms: {
            create() { return Promise.resolve(); },
            clear() { return Promise.resolve(); },
            onAlarm: { addListener() {} },
        },
        tabs: {
            query() { return Promise.resolve([]); },
            sendMessage() { return Promise.resolve(); },
            create() { return Promise.resolve({ id: 1 }); },
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); },
        },
        action: {
            openPopup() { return Promise.resolve(); },
        },
    };

    const context = vm.createContext({
        console,
        browser: browserStub,
        navigator: { onLine: true, userAgent: 'node-test' },
        fetch: async () => ({ ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        URLSearchParams,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        AFFOSroulette,
    });

    const source = readBackgroundSource('\n;globalThis.__affoMeta = { markLocalItemModified };');
    vm.runInContext(source, context, { filename: 'background.js' });

    return {
        markLocalItemModified: context.__affoMeta.markLocalItemModified,
        storageData: storage.data,
    };
}

function createDriveOpsHarness() {
    const storage = createStorageStub({});
    const calls = [];

    const browserStub = {
        storage: {
            local: storage.local,
            onChanged: storage.onChanged,
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
            sendMessage() { return Promise.resolve(); },
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
        },
        alarms: {
            create() { return Promise.resolve(); },
            clear() { return Promise.resolve(); },
            onAlarm: { addListener() {} },
        },
        tabs: {
            query() { return Promise.resolve([]); },
            sendMessage() { return Promise.resolve(); },
            create() { return Promise.resolve({ id: 1 }); },
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); },
        },
        action: {
            openPopup() { return Promise.resolve(); },
        },
    };

    const context = vm.createContext({
        console,
        browser: browserStub,
        navigator: { onLine: true, userAgent: 'node-test' },
        fetch: async () => ({ ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        URLSearchParams,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        AFFOSroulette,
    });

    const source = readBackgroundSource('\n;globalThis.__affoDriveOps = { gdrivePutFile, gdriveDeleteFile };');
    vm.runInContext(source, context, { filename: 'background.js' });

    return {
        driveOps: context.__affoDriveOps,
        setFindFilesByName(fn) {
            context.findFilesByName = fn;
        },
        setGdriveFetch(fn) {
            context.gdriveFetch = async (url, options = {}) => {
                calls.push({ url, options });
                return fn(url, options);
            };
        },
        calls,
    };
}

function createGDriveAuthHarness({ localSeed, fetchImpl }) {
    const storage = createStorageStub({
        affoLegacySyncDataConsent: true,
        ...localSeed,
    });
    const alarmCalls = {
        create: 0,
        clear: 0,
    };

    const browserStub = {
        storage: {
            local: storage.local,
            onChanged: storage.onChanged,
        },
        runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
            sendMessage() { return Promise.resolve(); },
            getURL(file) { return `moz-extension://test/${file}`; },
            onMessage: { addListener() {} },
        },
        alarms: {
            create() {
                alarmCalls.create += 1;
                return Promise.resolve();
            },
            clear() {
                alarmCalls.clear += 1;
                return Promise.resolve();
            },
            onAlarm: { addListener() {} },
        },
        tabs: {
            query() { return Promise.resolve([]); },
            sendMessage() { return Promise.resolve(); },
            create() { return Promise.resolve({ id: 1 }); },
        },
        identity: {
            launchWebAuthFlow() { return Promise.resolve(); },
        },
        action: {
            openPopup() { return Promise.resolve(); },
        },
    };

    const context = vm.createContext({
        console,
        browser: browserStub,
        navigator: { onLine: true, userAgent: 'node-test' },
        fetch: fetchImpl,
        performance: { now: () => 0 },
        crypto: globalThis.crypto,
        TextEncoder: globalThis.TextEncoder,
        URLSearchParams,
        GDRIVE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
        GDRIVE_CLIENT_SECRET: 'test-client-secret',
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        AFFOSroulette,
    });

    const source = readBackgroundSource('\n;globalThis.__affoAuth = { exchangeCodeForTokens, refreshAccessToken };');
    vm.runInContext(source, context, { filename: 'background.js' });

    return {
        auth: context.__affoAuth,
        storageData: storage.data,
        alarmCalls,
    };
}

describe('Google Drive OAuth token handling', () => {
    it('preserves an existing refresh token when auth-code exchange omits it', async () => {
        const harness = createGDriveAuthHarness({
            localSeed: {
                affoGDriveTokens: { accessToken: 'old-access', refreshToken: 'old-refresh' },
                affoGDriveAuthStatus: {
                    state: 'reconnect_required',
                    reason: 'invalid_grant',
                    detail: 'Token has been expired or revoked.',
                    errorSubtype: '',
                    updatedAt: 1700000000000,
                    message: 'Google Drive authorization expired (Token has been expired or revoked.). Reconnect Google Drive.'
                }
            },
            fetchImpl: async (url) => {
                assert.equal(url, 'https://oauth2.googleapis.com/token');
                return {
                    ok: true,
                    json: async () => ({
                        access_token: 'new-access',
                        expires_in: 1800
                    })
                };
            }
        });

        const result = await harness.auth.exchangeCodeForTokens('auth-code', 'code-verifier', 'http://127.0.0.1:45678/');
        assert.equal(result.ok, true);
        assert.equal(harness.storageData.affoGDriveTokens.accessToken, 'new-access');
        assert.equal(harness.storageData.affoGDriveTokens.refreshToken, 'old-refresh');
        assert.equal(harness.storageData.affoGDriveAuthStatus, undefined);
        assert.equal(harness.storageData.affoSyncBackend, 'gdrive');
        assert.equal(harness.alarmCalls.create, 1);
    });

    it('fails auth immediately when Google does not return any refresh token', async () => {
        const harness = createGDriveAuthHarness({
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    access_token: 'new-access',
                    expires_in: 1800
                })
            })
        });

        await assert.rejects(
            () => harness.auth.exchangeCodeForTokens('auth-code', 'code-verifier', 'http://127.0.0.1:45678/'),
            /did not return a refresh token/
        );
        assert.equal(harness.storageData.affoGDriveTokens, undefined);
        assert.equal(harness.storageData.affoSyncBackend, undefined);
        assert.equal(harness.alarmCalls.create, 0);
    });

    it('clears stored tokens when Google rejects the refresh token', async () => {
        const harness = createGDriveAuthHarness({
            localSeed: {
                affoGDriveTokens: { accessToken: 'stale-access', refreshToken: 'stale-refresh' }
            },
            fetchImpl: async () => ({
                ok: false,
                status: 400,
                text: async () => JSON.stringify({
                    error: 'invalid_grant',
                    error_description: 'Token has been expired or revoked.',
                    error_subtype: 'invalid_rapt'
                })
            })
        });

        await assert.rejects(
            () => harness.auth.refreshAccessToken(),
            /Reconnect Google Drive/
        );
        assert.equal(harness.storageData.affoGDriveTokens, undefined);
        assert.equal(harness.storageData.affoSyncBackend, 'gdrive');
        assert.equal(harness.storageData.affoGDriveAuthStatus.state, 'reconnect_required');
        assert.equal(harness.storageData.affoGDriveAuthStatus.reason, 'invalid_grant');
        assert.equal(harness.storageData.affoGDriveAuthStatus.detail, 'Token has been expired or revoked.');
        assert.equal(harness.storageData.affoGDriveAuthStatus.errorSubtype, 'invalid_rapt');
        assert.match(harness.storageData.affoGDriveAuthStatus.message, /Token has been expired or revoked/);
        assert.match(harness.storageData.affoGDriveAuthStatus.message, /subtype: invalid_rapt/);
        assert.equal(harness.alarmCalls.clear, 1);
    });
});

describe('Google Drive domain sync (per-domain merge)', () => {
    it('pulls remote domains.json on first sync', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoSyncMeta: { lastSync: 0, items: {} },
            },
            remoteManifest: null,
            remoteAppFiles: {
                'domains.json': {
                    'news.example': { body: { fontName: 'Merriweather', variableAxes: {} } }
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.equal(harness.storageData.affoApplyMap['news.example'].body.fontName, 'Merriweather');
        assert.ok(harness.storageData.affoSyncMeta.items['domains.json']);
    });

    it('pushes local domains.json on first sync when no remote exists', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'local.example': { body: { fontName: 'Inter', variableAxes: {} } }
                },
                affoSyncMeta: { lastSync: 0, items: {} },
            },
            remoteManifest: null,
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const domainPut = harness.calls.put.find((call) => call.name === 'domains.json');
        assert.ok(domainPut, 'expected domains.json to be pushed');
        const pushed = JSON.parse(domainPut.content);
        assert.equal(pushed['local.example'].body.fontName, 'Inter');
    });

    it('syncs the example.com JavaScript-blocking default when the setting is absent', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoSyncMeta: { lastSync: 0, items: {} },
            },
            remoteManifest: null,
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const listPut = harness.calls.put.find((call) => call.name === 'block-javascript-domains.json');
        assert.ok(listPut, 'expected the absent-setting default to be pushed');
        assert.deepEqual(JSON.parse(listPut.content), ['example.com']);
    });

    for (const explicitEmpty of [false, true]) {
        it('syncs Apply After Parsing ' + (explicitEmpty ? 'explicit empty list' : 'unset default'), async () => {
            const harness = createHarness({
                localSeed: {
                    affoApplyMap: {},
                    affoSyncMeta: { lastSync: 0, items: {} },
                    ...(explicitEmpty ? {
                        affoApplyAfterParsingDomains: [],
                        affoApplyAfterParsingDomainsMeta: {
                            version: 1,
                            byOrigin: { 'www.tomsguide.com': { modified: 1000, deletedAt: 1000 } }
                        }
                    } : {})
                },
                remoteManifest: null
            });
            assert.equal((await harness.runSync()).ok, true);
            const listPut = harness.calls.put.find(call => call.name === 'apply-after-parsing-domains.json');
            if (explicitEmpty) {
                assert.ok(listPut);
                assert.deepEqual(JSON.parse(listPut.content), []);
            } else {
                assert.equal(listPut, undefined, 'Unset empty defaults need no remote write');
            }
        });
    }

    it('merges remote domains when remote is newer instead of clobbering local-only domains', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'old.example': { body: { fontName: 'OldFont', variableAxes: {} } }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: { 'domains.json': { modified: 100 } }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 200,
                items: { 'domains.json': { modified: 200 } }
            },
            remoteAppFiles: {
                'domains.json': {
                    'new.example': { body: { fontName: 'NewFont', variableAxes: {} } }
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.equal(harness.storageData.affoApplyMap['new.example'].body.fontName, 'NewFont');
        assert.equal(harness.storageData.affoApplyMap['old.example'].body.fontName, 'OldFont');
    });

    it('applies remote deletion tombstones from domains-meta.json', async () => {
        const deletedAt = 250;
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'old.example': { body: { fontName: 'OldFont', variableAxes: {} } },
                    'keep.example': { body: { fontName: 'KeepFont', variableAxes: {} } }
                },
                affoApplyMapMeta: {
                    version: 1,
                    byOrigin: {
                        'old.example': { modified: 100 },
                        'keep.example': { modified: 100 }
                    }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: {
                        'domains.json': { modified: 100 },
                        'domains-meta.json': { modified: 100 }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 300,
                items: {
                    'domains.json': { modified: deletedAt },
                    'domains-meta.json': { modified: deletedAt }
                }
            },
            remoteAppFiles: {
                'domains.json': {
                    'keep.example': { body: { fontName: 'KeepFont', variableAxes: {} } }
                },
                'domains-meta.json': {
                    version: 1,
                    byOrigin: {
                        'old.example': { modified: deletedAt, deletedAt },
                        'keep.example': { modified: 100 }
                    }
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.equal(harness.storageData.affoApplyMap['old.example'], undefined);
        assert.equal(harness.storageData.affoApplyMap['keep.example'].body.fontName, 'KeepFont');
    });

    it('pushes local domains.json when local is newer', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'local.example': { body: { fontName: 'LocalFont', variableAxes: {} } }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: { 'domains.json': { modified: 300 } }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 200,
                items: { 'domains.json': { modified: 200 } }
            },
            remoteAppFiles: {
                'domains.json': {
                    'remote.example': { body: { fontName: 'RemoteFont', variableAxes: {} } }
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const domainPut = harness.calls.put.find((call) => call.name === 'domains.json');
        assert.ok(domainPut, 'expected domains.json to be pushed');
        const pushed = JSON.parse(domainPut.content);
        assert.equal(pushed['local.example'].body.fontName, 'LocalFont');
    });

    it('skips sync when timestamps are equal', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'same.example': { body: { fontName: 'SameFont', variableAxes: {} } }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: { 'domains.json': { modified: 200 } }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 200,
                items: { 'domains.json': { modified: 200 } }
            },
            remoteAppFiles: {
                'domains.json': {
                    'same.example': { body: { fontName: 'SameFont', variableAxes: {} } }
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const domainPut = harness.calls.put.find((call) => call.name === 'domains.json');
        assert.equal(domainPut, undefined, 'should not push when timestamps are equal');
    });

    it('uses the current remote revision after merging domains changed since last seen', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'conflict.example': { body: { fontName: 'LocalFont', variableAxes: {} } }
                },
                affoSyncMeta: {
                    lastSync: 600,
                    items: {
                        'domains.json': {
                            modified: 500,
                            remoteRev: 'app-folder:domains.json:v1'
                        }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 550,
                items: { 'domains.json': { modified: 400 } }
            },
            remoteAppFiles: {
                'domains.json': {
                    'remote.example': { body: { fontName: 'RemoteFont', variableAxes: {} } }
                }
            },
            remoteFileInfo: {
                'app-folder/domains.json': {
                    id: 'app-folder:domains.json',
                    version: '2',
                    modifiedTime: '2026-01-01T00:00:00.050Z'
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const domainPut = harness.calls.put.find((call) => call.name === 'domains.json');
        assert.ok(domainPut, 'expected domains.json to be pushed after merge');
        const pushed = JSON.parse(domainPut.content);
        assert.equal(pushed['conflict.example'].body.fontName, 'LocalFont');
        assert.equal(pushed['remote.example'].body.fontName, 'RemoteFont');
    });

    it('refuses to push whole-file settings when remote revision changed since last seen', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoFavorites: {
                    LocalOnly: { fontName: 'LocalOnly', variableAxes: {} }
                },
                affoFavoritesOrder: ['LocalOnly'],
                affoSyncMeta: {
                    lastSync: 600,
                    items: {
                        'favorites.json': {
                            modified: 500,
                            remoteRev: 'app-folder:favorites.json:v1'
                        }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 550,
                items: { 'favorites.json': { modified: 400 } }
            },
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: {
                        RemoteOnly: { fontName: 'RemoteOnly', variableAxes: {} }
                    },
                    affoFavoritesOrder: ['RemoteOnly']
                }
            },
            remoteFileInfo: {
                'app-folder/favorites.json': {
                    id: 'app-folder:favorites.json',
                    version: '2',
                    modifiedTime: '2026-01-01T00:00:00.050Z'
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, false);

        const favoritesPut = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.equal(favoritesPut, undefined, 'should not push whole-file settings when revision conflict detected');
    });

    it('push-once overwrites remote despite a stale stored revision', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {
                    'force.example': { body: { fontName: 'LocalForce', variableAxes: {} } }
                },
                affoSyncMeta: {
                    lastSync: 600,
                    items: {
                        'domains.json': {
                            modified: 500,
                            remoteRev: 'app-folder:domains.json:v1'
                        }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 550,
                items: { 'domains.json': { modified: 400 } }
            },
            remoteAppFiles: {
                'domains.json': {
                    'remote.example': { body: { fontName: 'RemoteFont', variableAxes: {} } }
                }
            },
            remoteFileInfo: {
                'app-folder/domains.json': {
                    id: 'app-folder:domains.json',
                    version: '2',
                    modifiedTime: '2026-01-01T00:00:00.050Z'
                }
            }
        });

        const result = await harness.runSync({ mode: 'push' });
        assert.equal(result.ok, true);

        const domainPut = harness.calls.put.find((call) => call.name === 'domains.json');
        assert.ok(domainPut, 'expected domains.json to be force-pushed');
        const pushed = JSON.parse(domainPut.content);
        assert.equal(pushed['force.example'].body.fontName, 'LocalForce');
        assert.equal(pushed['remote.example'], undefined);
    });

    it('pull-once applies remote favorites even when local metadata is newer', async () => {
        const harness = createHarness({
            localSeed: {
                affoFavorites: {
                    LocalOnly: { fontName: 'LocalOnly', variableAxes: {} }
                },
                affoFavoritesOrder: ['LocalOnly'],
                affoSyncMeta: {
                    lastSync: 1000,
                    items: {
                        'favorites.json': { modified: 900 }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 1000,
                items: {
                    'favorites.json': { modified: 100 }
                }
            },
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: {
                        RemoteOnly: { fontName: 'RemoteOnly', variableAxes: {} }
                    },
                    affoFavoritesOrder: ['RemoteOnly']
                }
            }
        });

        const result = await harness.runSync({ mode: 'pull' });
        assert.equal(result.ok, true);
        assert.equal(harness.storageData.affoFavoritesOrder[0], 'RemoteOnly');
        assert.ok(harness.storageData.affoFavorites.RemoteOnly);

        const favoritesPut = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.equal(favoritesPut, undefined, 'pull-once should not push local favorites back');
    });
});

describe('WebDAV sync revision handling', () => {
    it('uses the ETag read during domain merge instead of a stale local ETag', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoApplyMap: {
                    'local.example': { body: { fontName: 'LocalFont', variableAxes: {} } }
                },
                affoApplyMapMeta: {
                    version: 1,
                    byOrigin: {
                        'local.example': { modified: 300 }
                    }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: {
                        'domains.json': { modified: 300, remoteRev: 'webdav-etag:"domains-v1"' },
                        'domains-meta.json': { modified: 300, remoteRev: 'webdav-etag:"domains-meta-v1"' }
                    }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 200,
                    items: {
                        'domains.json': { modified: 200 },
                        'domains-meta.json': { modified: 200 }
                    }
                },
                'domains.json': {
                    'remote.example': { body: { fontName: 'RemoteFont', variableAxes: {} } }
                },
                'domains-meta.json': {
                    version: 1,
                    byOrigin: {
                        'remote.example': { modified: 200 }
                    }
                }
            },
            remoteEtags: {
                'domains.json': '"domains-v2"',
                'domains-meta.json': '"domains-meta-v2"',
                'sync-manifest.json': '"manifest-v2"'
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const domainPut = harness.calls.put.find((call) => call.name === 'domains.json');
        assert.ok(domainPut, 'expected domains.json to be pushed after merge');
        assert.equal(domainPut.ifMatch, '"domains-v2"');
        const pushedDomains = JSON.parse(domainPut.content);
        assert.equal(pushedDomains['local.example'].body.fontName, 'LocalFont');
        assert.equal(pushedDomains['remote.example'].body.fontName, 'RemoteFont');

        const domainMetaPut = harness.calls.put.find((call) => call.name === 'domains-meta.json');
        assert.ok(domainMetaPut, 'expected domains-meta.json to be pushed after merge');
        assert.equal(domainMetaPut.ifMatch, '"domains-meta-v2"');
    });

    it('leaves retired aggressive preferences alone when syncing with older clients', async () => {
        const list = 'aggressive-domains.json';
        const meta = 'aggressive-domains-meta.json';
        const harness = createWebDavHarness({
            localSeed: { affoAggressiveDomains: ['local.example'] },
            remoteFiles: {
                'sync-manifest.json': { version: 1, lastSync: 200, items: {
                    [list]: { modified: 200 }, [meta]: { modified: 200 }
                } },
                [list]: ['remote.example'],
                [meta]: { version: 1, byOrigin: { 'remote.example': { modified: 200 } } }
            }
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.storageData.affoAggressiveDomains, ['local.example']);
        assert.deepEqual(harness.remote.files[list], ['remote.example']);
        assert.ok([...harness.calls.get, ...harness.calls.put].every(({ name }) => name !== list && name !== meta));
    });

    it('uses the ETag read during domain-list merge instead of a stale local ETag', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoInlineApplyDomains: ['local.example'],
                affoInlineApplyDomainsMeta: {
                    version: 1,
                    byOrigin: {
                        'local.example': { modified: 300 }
                    }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: {
                        'inline-apply-domains.json': { modified: 300, remoteRev: 'webdav-etag:"inline-v1"' },
                        'inline-apply-domains-meta.json': { modified: 300, remoteRev: 'webdav-etag:"inline-meta-v1"' }
                    }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 200,
                    items: {
                        'inline-apply-domains.json': { modified: 200 },
                        'inline-apply-domains-meta.json': { modified: 200 }
                    }
                },
                'inline-apply-domains.json': ['remote.example'],
                'inline-apply-domains-meta.json': {
                    version: 1,
                    byOrigin: {
                        'remote.example': { modified: 200 }
                    }
                }
            },
            remoteEtags: {
                'inline-apply-domains.json': '"inline-v2"',
                'inline-apply-domains-meta.json': '"inline-meta-v2"',
                'sync-manifest.json': '"manifest-v2"'
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const inlinePut = harness.calls.put.find((call) => call.name === 'inline-apply-domains.json');
        assert.ok(inlinePut, 'expected inline-apply-domains.json to be pushed after merge');
        assert.equal(inlinePut.ifMatch, '"inline-v2"');
        const pushedDomains = JSON.parse(inlinePut.content);
        assert.deepEqual(pushedDomains, ['local.example', 'remote.example']);

        const inlineMetaPut = harness.calls.put.find((call) => call.name === 'inline-apply-domains-meta.json');
        assert.ok(inlineMetaPut, 'expected inline-apply-domains-meta.json to be pushed after merge');
        assert.equal(inlineMetaPut.ifMatch, '"inline-meta-v2"');
    });

    it('does not send weak ETags with If-Match and bypasses the HTTP cache for DAV reads', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoApplyMap: {
                    'local.example': { body: { fontName: 'LocalFont', variableAxes: {} } }
                },
                affoApplyMapMeta: {
                    version: 1,
                    byOrigin: {
                        'local.example': { modified: 300 }
                    }
                },
                affoSyncMeta: {
                    lastSync: 300,
                    items: {
                        'domains.json': { modified: 300, remoteRev: 'webdav-etag:W/"domains-v1"' },
                        'domains-meta.json': { modified: 300, remoteRev: 'webdav-etag:W/"domains-meta-v1"' }
                    }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 200,
                    items: {
                        'domains.json': { modified: 200 },
                        'domains-meta.json': { modified: 200 }
                    }
                },
                'domains.json': {
                    'remote.example': { body: { fontName: 'RemoteFont', variableAxes: {} } }
                },
                'domains-meta.json': {
                    version: 1,
                    byOrigin: {
                        'remote.example': { modified: 200 }
                    }
                }
            },
            remoteEtags: {
                'domains.json': 'W/"domains-v2"',
                'domains-meta.json': 'W/"domains-meta-v2"',
                'sync-manifest.json': 'W/"manifest-v2"'
            },
            putEtagMode: 'weak'
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.ok(harness.calls.put.length >= 3, 'expected merged domain files and manifest to be written');
        assert.ok(harness.calls.put.every((call) => call.ifMatch === null));
        assert.ok(harness.calls.get.length > 0);
        assert.ok(harness.calls.get.every((call) => call.cache === 'no-store'));
        assert.equal(harness.storageData.affoSyncMeta.items['domains.json'].remoteRev, undefined);
        assert.equal(harness.storageData.affoSyncMeta.items['domains-meta.json'].remoteRev, undefined);
    });

    it('ignores a previously stored weak ETag when pushing a whole-file setting', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoFavorites: {
                    Local: { fontName: 'Local', variableAxes: {} }
                },
                affoFavoritesOrder: ['Local'],
                affoSyncMeta: {
                    lastSync: 300,
                    items: {
                        'favorites.json': {
                            modified: 300,
                            remoteRev: 'webdav-etag:W/"favorites-v1"'
                        }
                    }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 200,
                    items: { 'favorites.json': { modified: 200 } }
                },
                'favorites.json': {
                    affoFavorites: { Remote: { fontName: 'Remote', variableAxes: {} } },
                    affoFavoritesOrder: ['Remote']
                }
            },
            remoteEtags: {
                'favorites.json': 'W/"favorites-v2"',
                'sync-manifest.json': 'W/"manifest-v2"'
            },
            putEtagMode: 'weak'
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        const favoritesPut = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.ok(favoritesPut);
        assert.equal(favoritesPut.ifMatch, null);
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev, undefined);
    });

    it('keeps normal sync working after push-once when the DAV server only returns weak ETags', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoApplyMap: {
                    'first.example': { body: { fontName: 'FirstFont', variableAxes: {} } }
                },
                affoApplyMapMeta: {
                    version: 1,
                    byOrigin: {
                        'first.example': { modified: 100 }
                    }
                },
                affoSyncMeta: {
                    lastSync: 100,
                    items: {
                        'domains.json': { modified: 100 },
                        'domains-meta.json': { modified: 100 }
                    }
                },
            },
            remoteFiles: {},
            remoteEtags: {},
            putEtagMode: 'weak'
        });

        const pushResult = await harness.runSync({ mode: 'push' });
        assert.equal(pushResult.ok, true);
        const putsAfterPushOnce = harness.calls.put.length;

        const nextModified = Date.now() + 10000;
        harness.storageData.affoApplyMap['second.example'] = {
            body: { fontName: 'SecondFont', variableAxes: {} }
        };
        harness.storageData.affoApplyMapMeta.byOrigin['second.example'] = { modified: nextModified };
        harness.storageData.affoSyncMeta.items['domains.json'] = { modified: nextModified };
        harness.storageData.affoSyncMeta.items['domains-meta.json'] = { modified: nextModified };

        const syncResult = await harness.runSync();
        assert.equal(syncResult.ok, true);
        const normalSyncPuts = harness.calls.put.slice(putsAfterPushOnce);
        assert.ok(normalSyncPuts.some((call) => call.name === 'domains.json'));
        assert.ok(normalSyncPuts.some((call) => call.name === 'sync-manifest.json'));
        assert.ok(normalSyncPuts.every((call) => call.ifMatch === null));
    });

    it('refetches a strong ETag when a successful PUT response omits it', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoFavorites: {
                    Local: { fontName: 'Local', variableAxes: {} }
                },
                affoFavoritesOrder: ['Local'],
                affoSyncMeta: {
                    lastSync: 100,
                    items: { 'favorites.json': { modified: 100 } }
                },
            },
            remoteFiles: {},
            remoteEtags: {},
            omitPutResponseEtag: true
        });

        const result = await harness.runSync({ mode: 'push' });
        assert.equal(result.ok, true);
        assert.match(
            harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev,
            /^webdav-etag:"favorites\.json-put-/
        );
        assert.ok(harness.calls.get.some((call) => call.name === 'favorites.json' && call.cache === 'no-store'));
    });

    it('keeps pulled revisions when remote timestamps are older so the next sync does not push', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoFavorites: {
                    LocalOnly: { fontName: 'LocalOnly', variableAxes: {} }
                },
                affoFavoritesOrder: ['LocalOnly'],
                affoKnownSerif: ['Local Serif'],
                affoCustomFontAxes: {
                    LocalOnly: [{ tag: 'TEST', min: 0, max: 1, default: 0 }]
                },
                affoSyncMeta: {
                    lastSync: 600,
                    items: {
                        'favorites.json': { modified: 500, remoteRev: 'webdav-etag:"favorites-v1"' },
                        'known-serif.json': { modified: 500, remoteRev: 'webdav-etag:"known-serif-v1"' },
                        'custom-font-axes.json': { modified: 500, remoteRev: 'webdav-etag:"custom-font-axes-v1"' }
                    }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 200,
                    items: {
                        'favorites.json': { modified: 200 },
                        'known-serif.json': { modified: 200 },
                        'custom-font-axes.json': { modified: 200 }
                    }
                },
                'favorites.json': {
                    affoFavorites: {
                        RemoteOnly: { fontName: 'RemoteOnly', variableAxes: {} }
                    },
                    affoFavoritesOrder: ['RemoteOnly']
                },
                'known-serif.json': ['Remote Serif'],
                'custom-font-axes.json': {
                    RemoteOnly: [{ tag: 'TEST', min: 0, max: 1, default: 1 }]
                }
            },
            remoteEtags: {
                'favorites.json': '"favorites-v2"',
                'known-serif.json': '"known-serif-v2"',
                'custom-font-axes.json': '"custom-font-axes-v2"',
                'sync-manifest.json': '"manifest-v2"'
            }
        });

        const pullResult = await harness.runSync({ mode: 'pull' });
        assert.equal(pullResult.ok, true);
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].modified, 200);
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev, 'webdav-etag:"favorites-v2"');
        assert.equal(harness.storageData.affoSyncMeta.items['known-serif.json'].remoteRev, 'webdav-etag:"known-serif-v2"');
        assert.equal(harness.storageData.affoSyncMeta.items['custom-font-axes.json'].remoteRev, 'webdav-etag:"custom-font-axes-v2"');

        const syncResult = await harness.runSync();
        assert.equal(syncResult.ok, true);
        assert.equal(harness.calls.put.length, 0, 'normal sync after pull should not upload unchanged pulled files');
    });

    it('clears stale revisions when pull removes a missing remote file', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoFavorites: {
                    LocalOnly: { fontName: 'LocalOnly', variableAxes: {} }
                },
                affoFavoritesOrder: ['LocalOnly'],
                affoSyncMeta: {
                    lastSync: 600,
                    items: {
                        'favorites.json': { modified: 500, remoteRev: 'webdav-etag:"favorites-v1"' }
                    }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 200,
                    items: {}
                }
            },
            remoteEtags: {
                'sync-manifest.json': '"manifest-v2"'
            }
        });

        const pullResult = await harness.runSync({ mode: 'pull' });
        assert.equal(pullResult.ok, true);
        assert.deepEqual(harness.storageData.affoFavorites, {});
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].modified, 0);
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev, undefined);

        const syncResult = await harness.runSync();
        assert.equal(syncResult.ok, true);
        const favoritesPut = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.equal(favoritesPut, undefined, 'normal sync should not recreate a file removed by pull');
    });

    it('merges and retries the manifest write when a concurrent device changes it mid-sync', async () => {
        let manifestPutAttempts = 0;
        const harness = createWebDavHarness({
            localSeed: {
                affoFavorites: {
                    Local: { fontName: 'Local', variableAxes: {} }
                },
                affoFavoritesOrder: ['Local'],
                affoSyncMeta: {
                    lastSync: 1000,
                    // Local favorites are newer than remote, so this sync pushes them
                    // and must then update the manifest. No remoteRev → favorites push
                    // is unconditional; the conflict we exercise is on the manifest.
                    items: { 'favorites.json': { modified: 900 } }
                },
            },
            remoteFiles: {
                'sync-manifest.json': {
                    version: 1,
                    lastSync: 800,
                    items: { 'favorites.json': { modified: 800 } }
                },
                'favorites.json': {
                    affoFavorites: { Remote: { fontName: 'Remote', variableAxes: {} } },
                    affoFavoritesOrder: ['Remote']
                }
            },
            remoteEtags: {
                'sync-manifest.json': '"manifest-v1"',
                'favorites.json': '"favorites-v1"'
            },
            onPut({ name, remote, response }) {
                if (name !== 'sync-manifest.json') return null;
                manifestPutAttempts += 1;
                if (manifestPutAttempts === 1) {
                    // Simulate another device updating the manifest between our GET
                    // and PUT: it added an unrelated item and bumped the ETag.
                    remote.files['sync-manifest.json'] = {
                        version: 1,
                        lastSync: 1500,
                        items: {
                            'favorites.json': { modified: 800 },
                            'other.json': { modified: 1500 }
                        }
                    };
                    remote.etags['sync-manifest.json'] = '"manifest-v2"';
                    return response(412);
                }
                return null;
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        // It should have retried the manifest write after the conflict.
        assert.equal(manifestPutAttempts, 2);

        // The retried manifest must contain both our pushed entry and the
        // concurrent device's entry — neither side is clobbered.
        const finalManifest = harness.remote.files['sync-manifest.json'];
        assert.equal(finalManifest.items['favorites.json'].modified, 900);
        assert.equal(finalManifest.items['other.json'].modified, 1500);
    });

    it('does not clobber a manifest another device creates between our GET and write', async () => {
        let manifestGets = 0;
        const manifestPuts = [];
        const harness = createWebDavHarness({
            localSeed: {
                affoFavorites: {
                    Local: { fontName: 'Local', variableAxes: {} }
                },
                affoFavoritesOrder: ['Local'],
                affoSyncMeta: {
                    lastSync: 1000,
                    items: { 'favorites.json': { modified: 900 } }
                },
            },
            // No remote manifest at start: this is a first sync for this device.
            remoteFiles: {},
            remoteEtags: {},
            onGet({ name, remote, response }) {
                if (name !== 'sync-manifest.json') return undefined;
                manifestGets += 1;
                if (manifestGets === 1) {
                    // After our initial (notFound) read, another device creates the
                    // manifest. Our recheck (the second GET) must then see it.
                    remote.files['sync-manifest.json'] = {
                        version: 1,
                        lastSync: 1500,
                        items: { 'other.json': { modified: 1500 } }
                    };
                    remote.etags['sync-manifest.json'] = '"manifest-created"';
                    return response(404);
                }
                return undefined;
            },
            onPut({ name, ifMatch }) {
                if (name === 'sync-manifest.json') manifestPuts.push(ifMatch);
                return null;
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        // The manifest write must go through the optimistic path (If-Match the
        // concurrently-created revision), not an unconditional create.
        assert.equal(manifestPuts.length, 1);
        assert.equal(manifestPuts[0], '"manifest-created"');

        // The other device's entry must survive alongside ours.
        const finalManifest = harness.remote.files['sync-manifest.json'];
        assert.equal(finalManifest.items['favorites.json'].modified, 900);
        assert.equal(finalManifest.items['other.json'].modified, 1500);
    });
});

describe('WebDAV sync conflict recovery and concurrent local edits', () => {
    const favorites = (name) => ({
        affoFavorites: { [name]: { fontName: name, variableAxes: {} } },
        affoFavoritesOrder: [name],
    });
    const seed = (modified = 300, name = 'Local') => ({
        ...favorites(name),
        affoSyncMeta: {
            lastSync: 100,
            items: { 'favorites.json': { modified, remoteRev: 'webdav-etag:"favorites-v1"' } },
        },
    });
    const files = (modified = 100, name = 'Remote') => ({
        'sync-manifest.json': { version: 1, lastSync: modified, items: { 'favorites.json': { modified } } },
        'favorites.json': favorites(name),
    });
    const etags = () => ({ 'sync-manifest.json': '"manifest-v1"', 'favorites.json': '"favorites-v1"' });
    const failures = (harness) => harness.calls.notifications.filter((message) => message.type === 'affoSyncFailed');

    for (const asyncOnChanged of [false, true]) {
        it(`keeps the successful upload revision when local edits arrive during PUT (async events: ${asyncOnChanged})`, async () => {
            let edited = false;
            const harness = createWebDavHarness({
                localSeed: seed(), remoteFiles: files(), remoteEtags: etags(), asyncOnChanged,
                async onPut({ name }) {
                    if (name === 'favorites.json' && !edited) {
                        edited = true;
                        await harness.editLocal(favorites('EditedDuringUpload'));
                    }
                },
            });
            assert.equal((await harness.runSync()).ok, true);
            const state = harness.storageData.affoSyncMeta.items['favorites.json'];
            assert.ok(state.modified > 300);
            assert.equal(state.remoteRev, `webdav-etag:${harness.remote.etags['favorites.json']}`);
            assert.match(state.remoteHash, /^sha256:/);
            assert.deepEqual(harness.storageData.affoFavorites, favorites('EditedDuringUpload').affoFavorites);
            assert.equal((await harness.runSync()).ok, true);
            assert.deepEqual(harness.remote.files['favorites.json'], favorites('EditedDuringUpload'));
            assert.equal(failures(harness).length, 0);
        });
    }

    for (const mode of ['merge', 'pull']) {
        it(`preserves a local favorite edit while an incoming ${mode} is pending`, async () => {
            let edited = false;
            const harness = createWebDavHarness({
                localSeed: seed(100), remoteFiles: files(200),
                remoteEtags: { ...etags(), 'favorites.json': '"favorites-v2"' },
                async onGet({ name }) {
                    if (name === 'favorites.json' && !edited) {
                        edited = true;
                        await harness.editLocal(favorites('EditedDuringDownload'));
                    }
                },
            });
            const result = await harness.runSync({ mode });
            assert.equal(result.ok, false, 'a genuine whole-file conflict must remain explicit');
            assert.deepEqual(harness.storageData.affoFavorites, favorites('EditedDuringDownload').affoFavorites);
            assert.deepEqual(harness.remote.files['favorites.json'], favorites('Remote'));
            assert.equal(failures(harness).length, 1, 'only the final error is shown');
            assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev, 'webdav-etag:"favorites-v1"');
        });
    }

    it('does not retry an incoming whole-file replacement over a local edit when the remote clock is ahead', async () => {
        let reads = 0;
        const harness = createWebDavHarness({
            localSeed: seed(100), remoteFiles: files(5000),
            remoteEtags: { ...etags(), 'favorites.json': '"ahead"' },
            clock: class extends Date { static now() { return 1000; } },
            async onGet({ name }) {
                if (name !== 'favorites.json') return;
                reads += 1;
                if (reads === 1) await harness.editLocal(favorites('EditedDuringDownload'));
            },
        });
        assert.equal((await harness.runSync()).ok, false);
        assert.equal(reads, 1);
        assert.deepEqual(harness.storageData.affoFavorites, favorites('EditedDuringDownload').affoFavorites);
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('Remote'));
    });

    for (const [key, filename, original, remoteValue, edit] of [
        ['affoCustomFontsCss', 'custom-fonts.css', 'old css', 'remote css', 'edited css'],
        ['affoKnownSerif', 'known-serif.json', ['Old'], ['Remote'], ['Edited']],
        ['affoKnownSans', 'known-sans.json', ['Old'], ['Remote'], ['Edited']],
        ['affoDetectionSkipFonts', 'detection-skip-fonts.json', ['Old'], ['Remote'], ['Edited']],
        ['affoPreservedFonts', 'preserved-fonts.json', ['Old'], ['Remote'], ['Edited']],
        ['affoCustomFontAxes', 'custom-font-axes.json', { Old: [] }, { Remote: [] }, { Edited: [] }],
    ]) {
        it(`preserves edits during a ${filename} download`, async () => {
            let edited = false;
            const harness = createWebDavHarness({
                localSeed: {
                    [key]: original,
                    affoSyncMeta: { items: { [filename]: { modified: 100, remoteRev: 'webdav-etag:"v1"' } } },
                },
                remoteFiles: {
                    'sync-manifest.json': { items: { [filename]: { modified: 200 } } },
                    [filename]: remoteValue,
                },
                remoteEtags: { [filename]: '"v2"' },
                async onGet({ name }) {
                    if (name === filename && !edited) {
                        edited = true;
                        await harness.editLocal({ [key]: edit });
                    }
                },
            });
            assert.equal((await harness.runSync()).ok, false);
            assert.deepEqual(harness.storageData[key], edit);
            assert.deepEqual(harness.remote.files[filename], remoteValue);
        });
    }

    it('recovers a changed ETag when the remote contents still match the acknowledged baseline', async () => {
        const harness = createWebDavHarness({ localSeed: seed(), remoteFiles: files(), remoteEtags: etags() });
        assert.equal((await harness.runSync()).ok, true);
        harness.remote.etags['favorites.json'] = '"changed-etag-same-content"';
        // Reformat JSON and reorder keys without changing its meaning.
        harness.remote.files['favorites.json'] = JSON.stringify({
            affoFavoritesOrder: ['Local'], affoFavorites: favorites('Local').affoFavorites,
        });
        await harness.editLocal(favorites('NextLocal'));
        const before = harness.calls.put.length;
        assert.equal((await harness.runSync()).ok, true);
        const puts = harness.calls.put.slice(before).filter((call) => call.name === 'favorites.json');
        assert.equal(puts.length, 1);
        assert.equal(puts[0].ifMatch, '"changed-etag-same-content"');
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('NextLocal'));
        assert.equal(failures(harness).length, 0);
        assert.equal(harness.remote.files['sync-manifest.json'].items['favorites.json'].remoteHash, undefined);
    });

    it('does not mark two edits in the same millisecond as the same synced version', async () => {
        let edited = false;
        const harness = createWebDavHarness({
            localSeed: seed(), remoteFiles: files(), remoteEtags: etags(),
            clock: class extends Date { static now() { return 1000; } },
            async onPut({ name }) {
                if (name !== 'favorites.json' || edited) return;
                edited = true;
                await harness.editLocal(favorites('SecondEdit'));
            },
        });
        await harness.editLocal(favorites('FirstEdit'));
        assert.equal((await harness.runSync()).ok, true);
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].modified, 1001);
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('SecondEdit'));
    });

    it('syncs an explicitly cleared custom CSS file as empty content', async () => {
        const harness = createWebDavHarness({
            localSeed: {
                affoCustomFontsCss: '',
                affoSyncMeta: { items: { 'custom-fonts.css': { modified: 300, remoteRev: 'webdav-etag:"css-v1"' } } },
            },
            remoteFiles: {
                'sync-manifest.json': { items: { 'custom-fonts.css': { modified: 100 } } },
                'custom-fonts.css': 'old css',
            },
            remoteEtags: { 'custom-fonts.css': '"css-v1"' },
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.equal(harness.remote.files['custom-fonts.css'], '');
    });

    it('recognizes a previously completed upload without overwriting it again', async () => {
        const harness = createWebDavHarness({
            localSeed: seed(), remoteFiles: files(100, 'Local'),
            remoteEtags: { ...etags(), 'favorites.json': '"already-uploaded"' },
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.equal(harness.calls.put.filter((call) => call.name === 'favorites.json').length, 1);
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev, 'webdav-etag:"already-uploaded"');
    });

    const addFavorite = (values, name) => ({
        affoFavorites: { ...values.affoFavorites, ...favorites(name).affoFavorites },
        affoFavoritesOrder: [...values.affoFavoritesOrder, name],
    });

    for (const remoteTime of [200, 5000]) {
        it(`merges independent favorites with a remote timestamp of ${remoteTime} and retries a mid-upload edit`, async () => {
            let raced = false;
            const harness = createWebDavHarness({
                remoteFiles: files(100, 'Original'), remoteEtags: etags(),
                clock: class extends Date { static now() { return 1000; } },
                onPut({ name, remote }) {
                    if (name !== 'favorites.json' || raced) return;
                    raced = true;
                    remote.files[name] = addFavorite(remote.files[name], 'Third');
                    remote.etags[name] = '"third"';
                },
            });
            assert.equal((await harness.runSync()).ok, true);
            await harness.editLocal(addFavorite(favorites('Original'), 'Local'));
            harness.remote.files['favorites.json'] = addFavorite(favorites('Original'), 'Second');
            harness.remote.etags['favorites.json'] = '"second"';
            harness.remote.files['sync-manifest.json'].items['favorites.json'].modified = remoteTime;
            assert.equal((await harness.runSync()).ok, true);
            const expected = ['Original', 'Second', 'Third', 'Local'];
            assert.deepEqual(harness.storageData.affoFavoritesOrder, expected);
            assert.deepEqual(harness.remote.files['favorites.json'].affoFavoritesOrder, expected);
            assert.deepEqual(harness.calls.put.filter(c => c.name === 'favorites.json').map(c => c.ifMatch),
                ['"second"', '"third"']);
            assert.equal(harness.remote.files['sync-manifest.json'].favoritesBaseline, undefined);
            assert.equal((await harness.runSync()).ok, true);
            assert.equal(harness.calls.put.filter(c => c.name === 'favorites.json').length, 2);
        });
    }

    it('upgrades a verified hash and refuses conflicting edits to the same favorite', async () => {
        const harness = createWebDavHarness({ remoteFiles: files(), remoteEtags: etags() });
        await harness.runSync();
        delete harness.storageData.affoSyncMeta.favoritesBaseline;
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.storageData.affoSyncMeta.favoritesBaseline, favorites('Remote'));
        const local = favorites('Remote');
        local.affoFavorites.Remote.fontSize = 16;
        await harness.editLocal(local);
        harness.remote.files['favorites.json'].affoFavorites.Remote.fontSize = 19;
        harness.remote.etags['favorites.json'] = '"other"';
        const result = await harness.runSync();
        assert.equal(result.ok, false);
        assert.match(result.error, /Conflicting edits to “Remote”/);
        assert.equal(harness.storageData.affoFavorites.Remote.fontSize, 16);
        assert.equal(harness.remote.files['favorites.json'].affoFavorites.Remote.fontSize, 19);
        assert.equal((await harness.runSync({ mode: 'push' })).ok, true);
        assert.equal(harness.remote.files['favorites.json'].affoFavorites.Remote.fontSize, 16);
        assert.equal((await harness.runSync()).ok, true);
    });

    it('stops after one rejected PUT for divergent custom CSS and identifies the file', async () => {
        const name = 'custom-fonts.css';
        const harness = createWebDavHarness({
            localSeed: { affoCustomFontsCss: 'local', affoSyncMeta: {
                items: { [name]: { modified: 200, remoteRev: 'webdav-etag:"old"' } },
            } },
            remoteFiles: { 'sync-manifest.json': { items: { [name]: { modified: 100 } } }, [name]: 'remote' },
            remoteEtags: { [name]: '"new"' },
        });
        const result = await harness.runSync();
        assert.equal(result.ok, false);
        assert.match(result.error, /custom-fonts.css.*Both copies kept/);
        assert.equal(harness.calls.put.filter(call => call.name === name).length, 1);
        assert.equal(harness.storageData.affoCustomFontsCss, 'local');
        assert.equal(harness.remote.files[name], 'remote');
    });

    it('preserves both versions on edit/delete and saves a local diagnostic across successful runs', async () => {
        const harness = createWebDavHarness({ remoteFiles: files(), remoteEtags: etags() });
        await harness.runSync();
        await harness.editLocal({ affoFavorites: {}, affoFavoritesOrder: [] });
        harness.remote.files['favorites.json'].affoFavorites.Remote.fontSize = 18;
        harness.remote.etags['favorites.json'] = '"changed"';
        const result = await harness.runSync();
        assert.equal(result.ok, false);
        assert.match(result.error, /Conflicting edits to “Remote”/);
        assert.deepEqual(harness.storageData.affoFavorites, {});
        assert.equal(harness.remote.files['favorites.json'].affoFavorites.Remote.fontSize, 18);
        const saved = harness.storageData.affoSyncMeta.lastError;
        assert.equal(saved.message, result.error);
        assert.ok(saved.at > 0);
        assert.equal((await harness.runSync({ mode: 'pull' })).ok, true);
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.storageData.affoSyncMeta.lastError, saved);
        assert.equal(harness.remote.files['sync-manifest.json'].lastError, undefined);
    });

    it('retains pending edits on a second device when pushing unchanged favorites', async () => {
        const a = createWebDavHarness({ remoteFiles: files(), remoteEtags: etags() });
        const b = createWebDavHarness({ remoteFiles: files(), remoteEtags: etags() });
        await a.runSync();
        await b.runSync();
        await b.editLocal(favorites('Pending'));
        await a.editLocal(favorites('Temporary'));
        await a.editLocal(favorites('Remote'));
        assert.equal((await a.runSync({ mode: 'push' })).ok, true);
        assert.equal(a.remote.files['sync-manifest.json'].items['favorites.json'].modified, 100);
        assert.equal(a.storageData.affoSyncMeta.items['favorites.json'].modified, 100);
        assert.equal((await a.runSync()).ok, true);
        assert.equal(a.calls.put.some(c => c.name === 'favorites.json'), false);
        b.remote.files = a.remote.files;
        b.remote.etags = a.remote.etags;
        assert.equal((await b.runSync()).ok, true);
        assert.deepEqual(b.remote.files['favorites.json'], favorites('Pending'));
    });

    it('preserves map and list tombstones through push and a stale device merge', async () => {
        const meta = { version: 1, byOrigin: { 'gone.example': { modified: 100, deletedAt: 100 } } };
        const a = createWebDavHarness({
            localSeed: { affoInlineApplyDomains: [] },
            remoteFiles: { ...files(), 'domains.json': {}, 'domains-meta.json': meta,
                'inline-apply-domains.json': [], 'inline-apply-domains-meta.json': meta },
        });
        assert.equal((await a.runSync({ mode: 'push' })).ok, true);
        for (const key of ['domains-meta.json', 'inline-apply-domains-meta.json']) {
            assert.deepEqual(a.remote.files[key], meta);
        }
        const stale = { version: 1, byOrigin: { 'gone.example': { modified: 50 } } };
        const b = createWebDavHarness({
            localSeed: { affoApplyMap: { 'gone.example': { body: { fontName: 'Old' } } },
                affoApplyMapMeta: stale, affoInlineApplyDomains: ['gone.example'], affoInlineApplyDomainsMeta: stale },
            remoteFiles: a.remote.files, remoteEtags: a.remote.etags,
        });
        assert.equal((await b.runSync()).ok, true);
        assert.deepEqual(b.storageData.affoApplyMap, {});
        assert.deepEqual(b.storageData.affoInlineApplyDomains, []);
    });

    it('reports a missing advertised file without clearing local data or advancing lastSync', async () => {
        const harness = createWebDavHarness({
            localSeed: seed(), remoteFiles: { 'sync-manifest.json': files(500)['sync-manifest.json'] },
        });
        for (const mode of ['merge', 'pull']) {
            const result = await harness.runSync({ mode });
            assert.equal(result.ok, false);
            assert.match(result.error, /favorites.json.*missing/);
            assert.deepEqual(harness.storageData.affoFavorites, favorites('Local').affoFavorites);
            assert.equal(harness.storageData.affoSyncMeta.lastSync, 100);
        }
    });

    it('records failures before item processing starts', async () => {
        const harness = createWebDavHarness({
            onGet({ name, response }) {
                if (name === 'sync-manifest.json') return response(503);
            },
        });
        await assert.rejects(harness.runSync(), /503/);
        assert.match(harness.storageData.affoSyncMeta.lastError.message, /sync-manifest.json.*503/);
    });

    it('keeps both copies without repeating a stale PUT when no common snapshot is available', async () => {
        const harness = createWebDavHarness({
            localSeed: seed(), remoteFiles: files(200),
            remoteEtags: { ...etags(), 'favorites.json': '"other-device"' },
        });
        assert.equal((await harness.runSync()).ok, false);
        const puts = harness.calls.put.filter((call) => call.name === 'favorites.json');
        assert.equal(puts.length, 1);
        assert.match(harness.storageData.affoSyncMeta.lastError.message, /favorites.json.*Both copies kept/);
        assert.ok(puts.every((call) => call.ifMatch === '"favorites-v1"'));
        assert.deepEqual(harness.storageData.affoFavorites, favorites('Local').affoFavorites);
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('Remote'));
        assert.equal(failures(harness).length, 1);
    });

    it('re-reads a newer manifest after a conflict and safely pulls the newer remote value', async () => {
        let changed = false;
        const harness = createWebDavHarness({
            localSeed: seed(), remoteFiles: files(), remoteEtags: etags(),
            onPut({ name, remote }) {
                if (name !== 'favorites.json' || changed) return;
                changed = true;
                remote.files['favorites.json'] = favorites('NewerRemote');
                remote.etags['favorites.json'] = '"newer-remote"';
                remote.files['sync-manifest.json'].items['favorites.json'] = { modified: 400 };
                remote.etags['sync-manifest.json'] = '"newer-manifest"';
            },
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.storageData.affoFavorites, favorites('NewerRemote').affoFavorites);
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('NewerRemote'));
        assert.equal(failures(harness).length, 0);
    });

    it('does not bless a different value fetched after an upload with no response ETag', async () => {
        let changed = false;
        const harness = createWebDavHarness({
            localSeed: seed(), remoteFiles: files(), remoteEtags: etags(), omitPutResponseEtag: true,
            onGet({ name, remote }) {
                if (name !== 'favorites.json' || changed) return;
                changed = true;
                remote.files[name] = favorites('InterveningRemoteEdit');
                remote.etags[name] = '"foreign-revision"';
            },
        });
        assert.equal((await harness.runSync()).ok, false);
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('InterveningRemoteEdit'));
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteRev, 'webdav-etag:"favorites-v1"');
        assert.deepEqual(harness.storageData.affoFavorites, favorites('Local').affoFavorites);
        assert.equal(failures(harness).length, 1);
    });

    it('protects the first upload from another device creating the same file', async () => {
        let created = false;
        const localSeed = seed();
        delete localSeed.affoSyncMeta.items['favorites.json'].remoteRev;
        const harness = createWebDavHarness({
            localSeed, remoteFiles: {}, remoteEtags: {},
            onPut({ name, ifNoneMatch, remote }) {
                if (name !== 'favorites.json' || created) return;
                assert.equal(ifNoneMatch, '*');
                created = true;
                remote.files[name] = favorites('OtherDeviceCreated');
                remote.etags[name] = '"created-by-other-device"';
            },
        });
        assert.equal((await harness.runSync()).ok, false);
        assert.equal((await harness.runSync()).ok, false, 'subsequent manual sync must retain the absent baseline too');
        assert.deepEqual(harness.remote.files['favorites.json'], favorites('OtherDeviceCreated'));
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].remoteHash, 'missing');
    });

    for (const target of ['server', 'folder']) {
        it(`clears old server revisions and fingerprints when changing the ${target}`, async () => {
            const harness = createWebDavHarness({ localSeed: seed(), remoteFiles: files(), remoteEtags: etags() });
            assert.equal((await harness.runSync()).ok, true);
            assert.match(harness.storageData.affoSyncMeta.items['favorites.json'].remoteHash, /^sha256:/);
            if (target === 'server') {
                await harness.connectWebDav({ serverUrl: 'https://new.example/dav/', anonymous: true });
            } else {
                await harness.editLocal({ affoWebDavFolderSuffix: 'new' });
            }
            harness.remote.files = {};
            harness.remote.etags = {};
            const before = harness.calls.put.length;
            assert.equal((await harness.runSync()).ok, true);
            const put = harness.calls.put.slice(before).find((call) => call.name === 'favorites.json');
            assert.equal(put.ifMatch, null);
            assert.equal(put.ifNoneMatch, '*');
            assert.deepEqual(harness.remote.files['favorites.json'], favorites('Local'));
        });
    }

    it('keeps the last successful sync when saving the same effective WebDAV folder', async () => {
        const harness = createWebDavHarness({
            localSeed: { ...seed(), affoGDriveFolderSuffix: 'shared' },
            remoteFiles: files(), remoteEtags: etags(),
        });
        assert.equal((await harness.runSync()).ok, true);
        const before = JSON.parse(JSON.stringify(harness.storageData.affoSyncMeta));
        assert.ok(before.lastSync > 100);
        await harness.editLocal({ affoWebDavFolderSuffix: 'shared' });
        assert.deepEqual(harness.storageData.affoSyncMeta, before);
    });

    it('leaves the active DAV baselines intact when changing the inactive Drive folder', async () => {
        const harness = createWebDavHarness({ localSeed: { ...seed(), affoWebDavFolderSuffix: '' }, remoteFiles: files(), remoteEtags: etags() });
        assert.equal((await harness.runSync()).ok, true);
        const before = JSON.parse(JSON.stringify(harness.storageData.affoSyncMeta));
        await harness.editLocal({ affoGDriveFolderSuffix: 'unused' });
        assert.deepEqual(harness.storageData.affoSyncMeta, before);
    });

    it('clears WebDAV baselines when the inherited Drive folder changes', async () => {
        const harness = createWebDavHarness({
            localSeed: { ...seed(), affoGDriveFolderSuffix: 'old' },
            remoteFiles: files(), remoteEtags: etags(),
        });
        assert.equal((await harness.runSync()).ok, true);
        const item = () => harness.storageData.affoSyncMeta.items['favorites.json'];
        assert.ok(item().remoteRev);
        assert.ok(item().remoteHash);
        const modified = item().modified;
        await harness.editLocal({ affoGDriveFolderSuffix: 'new' });
        assert.equal(harness.storageData.affoSyncMeta.lastSync, 0);
        assert.equal(item().remoteRev, undefined);
        assert.equal(item().remoteHash, undefined);
        assert.equal(item().modified, modified);
    });

    it('downloads Line Change roulette settings and uploads later local edits', async () => {
        const filename = 'substack-roulette.json';
        const originalRules = [{ source: 'Custom font', target: 'Sroulette Sans' }];
        const harness = createWebDavHarness({
            localSeed: { affoSyncMeta: { items: {} } },
            remoteFiles: {
                'sync-manifest.json': { items: { [filename]: { modified: 200 } } },
                [filename]: {
                    affoSubstackRouletteLineChangeEnabled: false,
                    affoSubstackRouletteLineChangeRules: originalRules,
                },
            },
            remoteEtags: { [filename]: '"v1"' },
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.equal(harness.storageData.affoSubstackRouletteLineChangeEnabled, false);
        assert.deepEqual(harness.storageData.affoSubstackRouletteLineChangeRules, originalRules);
        await harness.editLocal({ affoSubstackRouletteLineChangeRules: [] });
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.remote.files[filename].affoSubstackRouletteLineChangeRules, []);
        assert.equal(harness.remote.files[filename].affoSubstackRouletteLineChangeEnabled, false);
    });

    it('preserves compound Roulette edits made during a download', async () => {
        let edited = false;
        const remoteRoulette = { affoSubstackRoulette: false, affoSubstackRouletteSerif: ['Remote'], affoSubstackRouletteSans: [] };
        const harness = createWebDavHarness({
            localSeed: {
                affoSubstackRoulette: true, affoSubstackRouletteSerif: ['Original'], affoSubstackRouletteSans: [],
                affoSyncMeta: { items: { 'substack-roulette.json': { modified: 100, remoteRev: 'webdav-etag:"old"' } } },
            },
            remoteFiles: {
                'sync-manifest.json': { items: { 'substack-roulette.json': { modified: 200 } } },
                'substack-roulette.json': remoteRoulette,
            },
            remoteEtags: { 'substack-roulette.json': '"new"' },
            async onGet({ name }) {
                if (name !== 'substack-roulette.json' || edited) return;
                edited = true;
                await harness.editLocal({ affoSubstackRouletteSerif: ['Edited'] });
            },
        });
        assert.equal((await harness.runSync()).ok, false);
        assert.equal(harness.storageData.affoSubstackRoulette, true);
        assert.deepEqual(harness.storageData.affoSubstackRouletteSerif, ['Edited']);
        assert.deepEqual(harness.remote.files['substack-roulette.json'], remoteRoulette);
    });

    it('re-merges local domain edits made while incoming domains are being fetched', async () => {
        let edited = false;
        const localConfig = { body: { fontName: 'Local', variableAxes: {} } };
        const remoteConfig = { body: { fontName: 'Remote', variableAxes: {} } };
        const harness = createWebDavHarness({
            localSeed: { affoApplyMap: {}, affoApplyMapMeta: { version: 1, byOrigin: {} } },
            remoteFiles: {
                'sync-manifest.json': { items: {} },
                'domains.json': { 'remote.example': remoteConfig },
                'domains-meta.json': { version: 1, byOrigin: { 'remote.example': { modified: 200 } } },
            },
            remoteEtags: { 'domains.json': '"domains-v1"', 'domains-meta.json': '"meta-v1"' },
            async onGet({ name }) {
                if (name !== 'domains.json' || edited) return;
                edited = true;
                await harness.editLocal({ affoApplyMap: { 'local.example': localConfig } });
            },
        });
        assert.equal((await harness.runSync()).ok, true);
        const expected = { 'local.example': localConfig, 'remote.example': remoteConfig };
        assert.deepEqual(harness.storageData.affoApplyMap, expected);
        assert.deepEqual(harness.remote.files['domains.json'], expected);
        assert.equal(failures(harness).length, 0);
    });

    it('re-merges a domain list after an ETag conflict without losing either addition', async () => {
        let changed = false;
        const harness = createWebDavHarness({
            localSeed: {
                affoInlineApplyDomains: ['local.example'],
                affoInlineApplyDomainsMeta: { version: 1, byOrigin: { 'local.example': { modified: 300 } } },
            },
            remoteFiles: {
                'sync-manifest.json': { items: {} },
                'inline-apply-domains.json': [],
                'inline-apply-domains-meta.json': { version: 1, byOrigin: {} },
            },
            remoteEtags: { 'inline-apply-domains.json': '"list-v1"', 'inline-apply-domains-meta.json': '"meta-v1"' },
            onPut({ name, remote }) {
                if (name !== 'inline-apply-domains.json' || changed) return;
                changed = true;
                remote.files[name] = ['remote.example'];
                remote.files['inline-apply-domains-meta.json'] = { version: 1, byOrigin: { 'remote.example': { modified: 400 } } };
                remote.etags[name] = '"list-v2"';
                remote.etags['inline-apply-domains-meta.json'] = '"meta-v2"';
            },
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(harness.storageData.affoInlineApplyDomains, ['local.example', 'remote.example']);
        assert.deepEqual(harness.remote.files['inline-apply-domains.json'], ['local.example', 'remote.example']);
        assert.equal(failures(harness).length, 0);
    });

    it('re-merges domain settings after another device changes them during PUT', async () => {
        let changed = false;
        const localConfig = { body: { fontName: 'Local', variableAxes: {} } };
        const remoteConfig = { body: { fontName: 'Remote', variableAxes: {} } };
        const harness = createWebDavHarness({
            localSeed: {
                affoApplyMap: { 'local.example': localConfig },
                affoApplyMapMeta: { version: 1, byOrigin: { 'local.example': { modified: 300 } } },
            },
            remoteFiles: { 'sync-manifest.json': { items: {} }, 'domains.json': {}, 'domains-meta.json': { version: 1, byOrigin: {} } },
            remoteEtags: { 'domains.json': '"domains-v1"', 'domains-meta.json': '"meta-v1"' },
            onPut({ name, remote }) {
                if (name !== 'domains.json' || changed) return;
                changed = true;
                remote.files[name] = { 'remote.example': remoteConfig };
                remote.files['domains-meta.json'] = { version: 1, byOrigin: { 'remote.example': { modified: 400 } } };
                remote.etags[name] = '"domains-v2"';
                remote.etags['domains-meta.json'] = '"meta-v2"';
            },
        });
        assert.equal((await harness.runSync()).ok, true);
        const expected = { 'local.example': localConfig, 'remote.example': remoteConfig };
        assert.deepEqual(harness.storageData.affoApplyMap, expected);
        assert.deepEqual(harness.remote.files['domains.json'], expected);
        const puts = harness.calls.put.filter((call) => call.name === 'domains.json');
        assert.equal(puts.length, 2);
        assert.equal(puts[1].ifMatch, '"domains-v2"');
        assert.equal(failures(harness).length, 0);
    });
});

describe('Google Drive first-sync behavior', () => {
    it('pulls remote favorites when the manifest is missing instead of overwriting remote data', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoFavorites: {
                    LocalOnly: { fontName: 'LocalOnly', variableAxes: {} }
                },
                affoFavoritesOrder: ['LocalOnly'],
                affoSyncMeta: { lastSync: 0, items: {} },
            },
            remoteManifest: null,
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: {
                        RemoteOnly: { fontName: 'RemoteOnly', variableAxes: {} }
                    },
                    affoFavoritesOrder: ['RemoteOnly']
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.equal(harness.storageData.affoFavoritesOrder[0], 'RemoteOnly');
        assert.ok(harness.storageData.affoFavorites.RemoteOnly);

        const favoritesPush = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.equal(favoritesPush, undefined);
    });

    it('preserves locally modified favorites when the manifest is missing (does not overwrite with remote)', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoFavorites: {
                    LocalOnly: { fontName: 'LocalOnly', variableAxes: {} }
                },
                affoFavoritesOrder: ['LocalOnly'],
                // Local has tracked modifications, but the remote manifest is gone.
                affoSyncMeta: { lastSync: 1000, items: { 'favorites.json': { modified: 900 } } },
            },
            remoteManifest: null,
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: {
                        RemoteOnly: { fontName: 'RemoteOnly', variableAxes: {} }
                    },
                    affoFavoritesOrder: ['RemoteOnly']
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        // Local data must survive and be re-pushed, not silently replaced by remote.
        assert.ok(harness.storageData.affoFavorites.LocalOnly);
        assert.equal(harness.storageData.affoFavorites.RemoteOnly, undefined);
        assert.equal(harness.storageData.affoFavoritesOrder[0], 'LocalOnly');

        const favoritesPush = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.ok(favoritesPush);
        assert.ok(JSON.parse(favoritesPush.content).affoFavorites.LocalOnly);
    });

    it('pulls Quick Pick order and custom tags without orphaned memberships', async () => {
        const harness = createHarness({
            localSeed: { affoApplyMap: {}, affoSyncMeta: { lastSync: 0, items: {} } },
            remoteManifest: null,
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: { A: { fontName: 'Inter' }, B: { fontName: 'Rubik' } },
                    affoFavoritesOrder: ['A', 'B'],
                    affoFavoriteTags: { quickPick: ['B', 'A'], custom: { Reading: ['B', 'Gone'], Empty: [] } }
                }
            }
        });
        assert.equal((await harness.runSync()).ok, true);
        assert.deepEqual(JSON.parse(JSON.stringify(harness.storageData.affoFavoriteTags)),
            { quickPick: ['B', 'A'], custom: { Reading: ['B'], Empty: [] } });
    });

    it('strips legacy fontFaceRule from favorites pulled from remote', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoSyncMeta: { lastSync: 0, items: {} },
            },
            remoteManifest: null,
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: {
                        RemoteCustom: {
                            fontName: 'RemoteCustom',
                            variableAxes: {},
                            fontFaceRule: '@font-face { font-family: "RemoteCustom"; src: url(test.woff2); }'
                        }
                    },
                    affoFavoritesOrder: ['RemoteCustom']
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.equal(
            Object.prototype.hasOwnProperty.call(harness.storageData.affoFavorites.RemoteCustom, 'fontFaceRule'),
            false
        );
    });

    it('strips fontFaceRule before pushing local favorites.json', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoFavorites: {
                    LocalCustom: {
                        fontName: 'LocalCustom',
                        variableAxes: {},
                        fontFaceRule: '@font-face { font-family: "LocalCustom"; src: url(local.woff2); }'
                    }
                },
                affoFavoritesOrder: ['LocalCustom'],
                affoSyncMeta: {
                    lastSync: 1000,
                    items: {
                        'favorites.json': { modified: 900 }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 1000,
                items: {
                    'favorites.json': { modified: 800 }
                }
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);

        const favoritesPush = harness.calls.put.find((call) => call.name === 'favorites.json');
        assert.ok(favoritesPush);
        const pushed = JSON.parse(favoritesPush.content);
        assert.equal(
            Object.prototype.hasOwnProperty.call(pushed.affoFavorites.LocalCustom, 'fontFaceRule'),
            false
        );
    });
});

describe('Sync write echo suppression', () => {
    it('does not re-mark items modified when its own writes are observed after the write resolves', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoFavorites: { Old: { fontName: 'Old', variableAxes: {} } },
                affoFavoritesOrder: ['Old'],
                affoSyncMeta: { lastSync: 0, items: { 'favorites.json': { modified: 100 } } },
            },
            // Remote favorites are newer, so this sync pulls them into local storage.
            remoteManifest: { version: 1, lastSync: 500, items: { 'favorites.json': { modified: 500 } } },
            remoteAppFiles: {
                'favorites.json': {
                    affoFavorites: { New: { fontName: 'New', variableAxes: {} } },
                    affoFavoritesOrder: ['New']
                }
            },
            // Fire onChanged after set() resolves — the real-browser race where a
            // "currently writing" flag would already be cleared.
            asyncOnChanged: true,
        });

        const result = await harness.runSync();
        assert.equal(result.ok, true);
        assert.ok(harness.storageData.affoFavorites.New);

        // Let the deferred onChanged + any fire-and-forget metadata writes settle.
        for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));

        // The pulled write must NOT be echoed back as a user edit: the favorites
        // metadata should still hold the pulled remote timestamp (500), not a fresh
        // Date.now() stamp that markLocalItemModified would have written.
        assert.equal(harness.storageData.affoSyncMeta.items['favorites.json'].modified, 500);
    });
});

describe('Google Drive sync queue behavior', () => {
    it('recovers after a thrown sync error and continues processing later sync requests', async () => {
        const harness = createQueueHarness();
        let runCount = 0;
        harness.setRunSync(async () => {
            runCount += 1;
            if (runCount === 1) {
                throw new Error('boom-once');
            }
            return { ok: true, attempt: runCount };
        });

        await assert.rejects(
            () => harness.enqueueSync({ notifyOnError: false }),
            /boom-once/
        );

        const second = await harness.enqueueSync({ notifyOnError: false });
        assert.equal(second.ok, true);
        assert.equal(runCount, 2);
        assert.equal(harness.notifications.length, 0);
    });
});

describe('Google Drive sync metadata writes', () => {
    it('serializes concurrent local metadata updates so keys are not lost', async () => {
        const harness = createSyncMetaHarness();

        await Promise.all([
            harness.markLocalItemModified('favorites.json'),
            harness.markLocalItemModified('known-serif.json'),
            harness.markLocalItemModified('domains.json')
        ]);

        const items = harness.storageData.affoSyncMeta.items;
        assert.ok(items['favorites.json']);
        assert.ok(items['known-serif.json']);
        assert.ok(items['domains.json']);
    });

    it('keeps previous lastSync when sync completes with errors', async () => {
        const harness = createHarness({
            localSeed: {
                affoApplyMap: {},
                affoSyncMeta: {
                    lastSync: 500,
                    items: {
                        'favorites.json': { modified: 100 }
                    }
                },
            },
            remoteManifest: {
                version: 1,
                lastSync: 600,
                items: {
                    'favorites.json': { modified: 600 }
                }
            },
            remoteAppFiles: {
                'favorites.json': '{bad-json'
            }
        });

        const result = await harness.runSync();
        assert.equal(result.ok, false);
        assert.equal(harness.storageData.affoSyncMeta.lastSync, 500);
    });
});

describe('Google Drive duplicate file cleanup behavior', () => {
    it('deletes duplicate files after gdrivePutFile updates the canonical file', async () => {
        const harness = createDriveOpsHarness();
        harness.setFindFilesByName(async () => [
            { id: 'latest-id' },
            { id: 'dup-one' },
            { id: 'dup-two' },
        ]);
        harness.setGdriveFetch(async (url, options) => {
            const method = options.method || 'GET';
            if (method === 'PATCH' && url.includes('/files/latest-id?uploadType=multipart')) {
                return { ok: true, json: async () => ({ id: 'latest-id' }) };
            }
            if (method === 'DELETE' && (url.endsWith('/dup-one') || url.endsWith('/dup-two'))) {
                return { ok: true, status: 204 };
            }
            return { ok: false, status: 500, json: async () => ({}) };
        });

        await harness.driveOps.gdrivePutFile(
            'example.json',
            'app-folder',
            JSON.stringify({ body: { fontName: 'Inter', variableAxes: {} } }),
            'application/json'
        );

        const deleteCalls = harness.calls.filter((call) => (call.options.method || 'GET') === 'DELETE');
        assert.equal(deleteCalls.length, 2);
        assert.ok(deleteCalls.some((call) => call.url.endsWith('/dup-one')));
        assert.ok(deleteCalls.some((call) => call.url.endsWith('/dup-two')));
    });

    it('removes all duplicate file IDs in gdriveDeleteFile', async () => {
        const harness = createDriveOpsHarness();
        harness.setFindFilesByName(async () => [
            { id: 'dup-a' },
            { id: 'dup-b' },
            { id: 'dup-c' },
        ]);
        harness.setGdriveFetch(async (_url, options) => {
            if ((options.method || 'GET') === 'DELETE') {
                return { ok: true, status: 204 };
            }
            return { ok: false, status: 500 };
        });

        await harness.driveOps.gdriveDeleteFile('stale.json', 'app-folder');

        const deleteCalls = harness.calls.filter((call) => (call.options.method || 'GET') === 'DELETE');
        assert.equal(deleteCalls.length, 3);
        assert.ok(deleteCalls.some((call) => call.url.endsWith('/dup-a')));
        assert.ok(deleteCalls.some((call) => call.url.endsWith('/dup-b')));
        assert.ok(deleteCalls.some((call) => call.url.endsWith('/dup-c')));
    });
});

describe('Google Drive alarms API fallback', () => {
    it('does not crash when alarms API is unavailable', async () => {
        const storage = createStorageStub({
            affoGDriveTokens: { accessToken: 'access-token', refreshToken: 'refresh-token' }
        });
        const browserStub = {
            storage: {
                local: storage.local,
                onChanged: storage.onChanged,
            },
            runtime: {
            getManifest: () => ({ manifest_version: 3, permissions: ['webRequestBlocking'] }),
                sendMessage() { return Promise.resolve(); },
                getURL(file) { return `moz-extension://test/${file}`; },
                onMessage: { addListener() {} },
            },
            tabs: {
                query() { return Promise.resolve([]); },
                sendMessage() { return Promise.resolve(); },
                create() { return Promise.resolve({ id: 1 }); },
            },
            identity: {
                launchWebAuthFlow() { return Promise.resolve(); },
            },
            action: {
                openPopup() { return Promise.resolve(); },
            },
        };

        const context = vm.createContext({
            console,
            browser: browserStub,
            navigator: { onLine: true, userAgent: 'node-test' },
            fetch: async () => ({ ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
            performance: { now: () => 0 },
            crypto: globalThis.crypto,
            TextEncoder: globalThis.TextEncoder,
            URLSearchParams,
            btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
            setTimeout,
            clearTimeout,
            Promise,
            Date,
            AFFOSroulette,
        });

        const source = readBackgroundSource('\n;globalThis.__affoAlarms = { startSyncAlarm };');
        vm.runInContext(source, context, { filename: 'background.js' });

        const res = await context.__affoAlarms.startSyncAlarm();
        assert.equal(res.ok, true);
        assert.equal(res.skipped, true);
        assert.equal(res.reason, 'alarms_unavailable');
    });
});
