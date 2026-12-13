/* global affoFindFamilyMetadata */
(function(root) {
  'use strict';

  if (root.AFFOBackgroundFontRuntime) {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = root.AFFOBackgroundFontRuntime;
    }
    return;
  }

  const FONT_CACHE_KEY = 'affoFontCache';
  const FONT_CACHE_DB_NAME = 'affo-font-cache';
  const FONT_CACHE_DB_VERSION = 2;
  const META = 'metadata';
  const TOTAL = ''; // Reserved key. Font URLs are nonempty.
  const CACHE_STORES = ['fonts', META];
  const FONT_CACHE_STORE = 'fonts';
  const FONT_CACHE_MAINTENANCE_KEY = 'affoFontCacheLastMaintenance';
  const CACHE_TTL = 365 * 24 * 60 * 60 * 1000; // 1 year
  const CACHE_MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const CACHE_MAINTENANCE_STARTUP_DELAY_MS = 5000;
  const MAX_CACHE_SIZE_BYTES = 80 * 1024 * 1024; // 80MB maximum cache size for Firefox
  const AFFO_FETCH_TIMEOUT_MS = 15000; // 15s timeout for remote CSS/font fetches
  const CACHE_WRITE_DEBOUNCE = 100; // Wait 100ms for more writes
  const TEXT_FETCH_CACHE_TTL = 10 * 60 * 1000; // 10 minutes for Google Fonts CSS responses
  const MAX_TEXT_FETCH_CACHE_ENTRIES = 64;

  let fontCacheDbPromise = null;
  let pendingCacheWrites = new Map();
  let cacheWriteTimer = null;
  let inFlightFetches = new Map();
  let textFetchCache = new Map();
  let runtimeGfMetadata = null;
  let runtimeGfMetadataPromise = null;
  let runtimeCss2UrlMemo = {};

  function debugLog() {
    if (root.AFFO_DEBUG === true) console.log.apply(console, arguments);
  }

  function debugWarn() {
    if (root.AFFO_DEBUG === true) console.warn.apply(console, arguments);
  }

  function getIndexedDb() {
    return root.indexedDB || null;
  }

  function openFontCacheDb() {
    if (fontCacheDbPromise) return fontCacheDbPromise;
    fontCacheDbPromise = new Promise((resolve, reject) => {
      const idb = getIndexedDb();
      if (!idb) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }

      const request = idb.open(FONT_CACHE_DB_NAME, FONT_CACHE_DB_VERSION);
      request.onupgradeneeded = function(event) {
        const db = event.target.result;
        const meta = db.createObjectStore(META, { keyPath: 'url' });
        meta.createIndex('timestamp', 'timestamp');
        let store;
        if (!db.objectStoreNames.contains(FONT_CACHE_STORE)) {
          store = db.createObjectStore(FONT_CACHE_STORE, { keyPath: 'url' });
        } else {
          store = request.transaction.objectStore(FONT_CACHE_STORE);
        }
        // Backfill v1 once inside the upgrade transaction. New databases
        // start empty. No subsequent accounting operation reads font bytes.
        if (event.oldVersion === 1) {
          let size = 0;
          store.openCursor().onsuccess = ({ target }) => {
            const cursor = target.result;
            if (!cursor) { meta.put({ url: TOTAL, size }); return; }
            const entry = cursor.value;
            size += entry.size;
            meta.put({ url: entry.url, size: entry.size, timestamp: entry.timestamp });
            cursor.continue();
          };
        }
      };
      request.onsuccess = function(event) {
        const db = event.target.result;
        db.onversionchange = function() {
          try { db.close(); } catch (_) { }
          fontCacheDbPromise = null;
        };
        resolve(db);
      };
      request.onerror = function() {
        reject(request.error || new Error('IndexedDB open failed'));
      };
      request.onblocked = function() {
        debugWarn('[AFFO Background] Font cache IndexedDB open blocked');
      };
    }).catch(e => {
      fontCacheDbPromise = null;
      throw e;
    });
    return fontCacheDbPromise;
  }

  function idbRequestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = function() { resolve(request.result); };
      request.onerror = function() { reject(request.error || new Error('IndexedDB request failed')); };
    });
  }

  function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = function() { resolve(); };
      transaction.onerror = function() { reject(transaction.error || new Error('IndexedDB transaction failed')); };
      transaction.onabort = function() { reject(transaction.error || new Error('IndexedDB transaction aborted')); };
    });
  }

  async function removeLegacyStorageFontCache() {
    try {
      await browser.storage.local.remove(FONT_CACHE_KEY);
    } catch (_) { }
  }

  function getCachedTextFetch(url) {
    const entry = textFetchCache.get(url);
    if (!entry) return null;
    if (Date.now() - entry.timestamp >= TEXT_FETCH_CACHE_TTL) {
      textFetchCache.delete(url);
      return null;
    }
    debugLog(`[AFFO Background] Text fetch cache HIT for ${url}`);
    return entry.text;
  }

  function setCachedTextFetch(url, text) {
    if (typeof text !== 'string') return;
    textFetchCache.set(url, {
      text,
      timestamp: Date.now()
    });
    while (textFetchCache.size > MAX_TEXT_FETCH_CACHE_ENTRIES) {
      const oldestKey = textFetchCache.keys().next().value;
      if (oldestKey === undefined) break;
      textFetchCache.delete(oldestKey);
    }
  }

  async function fetchGfMetadataForRuntime(url) {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return affoParseGfMetadataText(await res.text());
  }

  function getGfFamilyListForRuntime(metadata) {
    return affoGetMetadataFamilies(metadata)
      .map(family => family && (family.family || family.name))
      .filter(Boolean);
  }

  async function storeGfMetadataForRuntime(metadata) {
    const timestamp = Date.now();
    await browser.storage.local.set({
      gfMetadataCache: metadata,
      gfMetadataTimestamp: timestamp,
      gfFamilyListCache: Array.from(new Set(getGfFamilyListForRuntime(metadata))),
      gfFamilyListTimestamp: timestamp
    }).catch(e => debugWarn('[AFFO Background] Failed to store GF metadata:', e));
  }

  async function ensureRuntimeGfMetadata() {
    if (runtimeGfMetadata) return runtimeGfMetadata;
    if (runtimeGfMetadataPromise) return runtimeGfMetadataPromise;

    runtimeGfMetadataPromise = browser.storage.local.get('gfMetadataCache').then(async data => {
      if (data.gfMetadataCache && affoGetMetadataFamilies(data.gfMetadataCache).length) {
        return data.gfMetadataCache;
      }

      const localUrl = browser.runtime.getURL('data/gf-axis-registry.json');
      try {
        const metadata = await fetchGfMetadataForRuntime(localUrl);
        await storeGfMetadataForRuntime(metadata);
        return metadata;
      } catch (localError) {
        debugWarn('[AFFO Background] Local GF metadata load failed; trying remote metadata', localError);
        const metadata = await fetchGfMetadataForRuntime('https://fonts.google.com/metadata/fonts');
        await storeGfMetadataForRuntime(metadata);
        return metadata;
      }
    }).catch(e => {
      debugWarn('[AFFO Background] GF metadata unavailable for css2 URL resolution:', e);
      return { familyMetadataList: [] };
    }).then(metadata => {
      runtimeGfMetadata = metadata || { familyMetadataList: [] };
      runtimeGfMetadataPromise = null;
      return runtimeGfMetadata;
    });

    return runtimeGfMetadataPromise;
  }

  async function resolveCss2Url(fontName, options = {}) {
    const key = String(fontName || '').trim();
    if (!key || key.toLowerCase() === 'default') return '';
    const fallbackWhenMissing = !!options.fallbackWhenMissing;
    const memoKey = key + '|' + (fallbackWhenMissing ? 'fallback' : 'strict');
    if (Object.prototype.hasOwnProperty.call(runtimeCss2UrlMemo, memoKey)) {
      return runtimeCss2UrlMemo[memoKey];
    }

    const metadata = await ensureRuntimeGfMetadata();
    const css2Url = affoBuildCss2UrlFromMetadata(key, metadata, {
      fallbackWhenMissing,
      fallbackWhenMetadataEmpty: true
    });
    runtimeCss2UrlMemo[memoKey] = css2Url || '';
    return runtimeCss2UrlMemo[memoKey];
  }

  async function getGoogleFamilyInfo(fontName) {
    const metadata = await ensureRuntimeGfMetadata();
    const family = affoFindFamilyMetadata(metadata, fontName);
    return { family, axisRegistry: metadata.axisRegistry || [] };
  }

  function resetGfMetadataCache() {
    runtimeGfMetadata = null;
    runtimeGfMetadataPromise = null;
    runtimeCss2UrlMemo = {};
  }

  async function getCachedFont(url) {
    const startTime = performance.now();
    try {
      if (!getIndexedDb()) return null;
      const pendingEntry = pendingCacheWrites.get(url);
      if (pendingEntry && Date.now() - pendingEntry.timestamp < CACHE_TTL) {
        const duration = (performance.now() - startTime).toFixed(2);
        debugLog(`[AFFO Background] Font cache HIT from pending writes (${duration}ms) for ${url}`);
        return pendingEntry.data;
      }

      const db = await openFontCacheDb();
      const transaction = db.transaction(FONT_CACHE_STORE, 'readonly');
      const store = transaction.objectStore(FONT_CACHE_STORE);
      const entry = await idbRequestToPromise(store.get(url));
      if (entry && Date.now() - entry.timestamp < CACHE_TTL) {
        const duration = (performance.now() - startTime).toFixed(2);
        debugLog(`[AFFO Background] Font cache HIT from IndexedDB (${duration}ms) for ${url}`);
        return entry.data;
      }
      // Expired records are replaced on fetch or removed by daily maintenance.
      debugLog(`[AFFO Background] Font cache MISS for ${url}`);
      return null;
    } catch (e) {
      debugWarn('[AFFO Background] Error reading IndexedDB font cache:', e);
      return null;
    }
  }

  async function setCachedFont(url, arrayBufferData) {
    try {
      if (!getIndexedDb()) return;
      pendingCacheWrites.set(url, {
        url,
        data: arrayBufferData,
        timestamp: Date.now(),
        size: arrayBufferData.byteLength
      });

      debugLog(`[AFFO Background] Queued font for IndexedDB cache write: ${url} (${arrayBufferData.byteLength} bytes), ${pendingCacheWrites.size} pending`);

      if (cacheWriteTimer) {
        clearTimeout(cacheWriteTimer);
      }

      cacheWriteTimer = setTimeout(async () => {
        await flushCacheWrites();
      }, CACHE_WRITE_DEBOUNCE);

    } catch (e) {
      console.error(`[AFFO Background] Error queuing font cache:`, e);
    }
  }

  async function flushCacheWrites() {
    if (cacheWriteTimer) {
      clearTimeout(cacheWriteTimer);
      cacheWriteTimer = null;
    }
    if (pendingCacheWrites.size === 0) return;
    if (!getIndexedDb()) {
      pendingCacheWrites.clear();
      return;
    }

    // Background consumers treat buffers as immutable. IndexedDB clones
    // them on put and extension messaging copies them on delivery.
    const entriesToWrite = Array.from(pendingCacheWrites.values());
    pendingCacheWrites.clear();

    try {
      debugLog(`[AFFO Background] Flushing ${entriesToWrite.length} cached fonts to IndexedDB...`);
      const startTime = performance.now();

      const db = await openFontCacheDb();
      const transaction = db.transaction(CACHE_STORES, 'readwrite');
      const done = transactionDone(transaction);
      const store = transaction.objectStore(FONT_CACHE_STORE);
      const meta = transaction.objectStore(META);
      const totalSize = entriesToWrite.reduce((sum, entry) => sum + entry.size, 0);
      // IndexedDB runs these callbacks in request order in a single writer.
      let bytes;
      meta.get(TOTAL).onsuccess = e => { bytes = e.target.result?.size || 0; };
      entriesToWrite.forEach((entry, i) => {
        const { url, timestamp, size } = entry;
        meta.get(url).onsuccess = e => {
          bytes += size - (e.target.result?.size || 0);
          store.put(entry);
          const write = meta.put({ url, timestamp, size });
          if (i === entriesToWrite.length - 1) write.onsuccess = () => trimCache(store, meta, bytes);
        };
      });
      await done;
      await removeLegacyStorageFontCache();

      const duration = (performance.now() - startTime).toFixed(2);
      debugLog(`[AFFO Background] Cached ${entriesToWrite.length} fonts in IndexedDB (${(totalSize / (1024 * 1024)).toFixed(2)}MB) in ${duration}ms`);

    } catch (e) {
      debugWarn('[AFFO Background] Error flushing IndexedDB font cache:', e);
    }
  }

  function trimCache(store, meta, bytes) {
    if (bytes <= MAX_CACHE_SIZE_BYTES) {
      meta.put({ url: TOTAL, size: bytes });
      return;
    }
    // Keep newest entries that fit, skipping oversized individual fonts.
    let kept = 0;
    meta.index('timestamp').openCursor(null, 'prev').onsuccess = e => {
      const cursor = e.target.result;
      if (!cursor) { meta.put({ url: TOTAL, size: kept }); return; }
      const { url, size } = cursor.value;
      if (kept + size <= MAX_CACHE_SIZE_BYTES) kept += size;
      else {
        store.delete(url);
        cursor.delete();
      }
      cursor.continue();
    };
  }

  async function clearExpiredCache() {
    try {
      if (getIndexedDb()) {
        const db = await openFontCacheDb();
        const tx = db.transaction(CACHE_STORES, 'readwrite');
        const done = transactionDone(tx);
        const meta = tx.objectStore(META);
        const store = tx.objectStore(FONT_CACHE_STORE);
        const cutoff = Date.now() - CACHE_TTL;
        let removed = 0;
        meta.index('timestamp').openCursor(root.IDBKeyRange.upperBound(cutoff)).onsuccess = e => {
          const cursor = e.target.result;
          if (cursor) {
            removed += cursor.value.size;
            store.delete(cursor.value.url);
            cursor.delete();
            cursor.continue();
          } else if (removed) {
            meta.get(TOTAL).onsuccess = event => meta.put({ url: TOTAL, size: event.target.result.size - removed });
          }
        };
        await done;
      }
      await removeLegacyStorageFontCache();
    } catch (e) {
      debugWarn('[AFFO Background] Error cleaning IndexedDB font cache:', e);
    }
  }

  async function clearCache() {
    if (cacheWriteTimer) {
      clearTimeout(cacheWriteTimer);
      cacheWriteTimer = null;
    }
    pendingCacheWrites.clear();
    inFlightFetches.clear();
    textFetchCache.clear();
    try {
      if (!getIndexedDb()) {
        await removeLegacyStorageFontCache();
        return;
      }
      const db = await openFontCacheDb();
      const transaction = db.transaction(CACHE_STORES, 'readwrite');
      const done = transactionDone(transaction);
      transaction.objectStore(FONT_CACHE_STORE).clear();
      transaction.objectStore(META).clear();
      await done;
    } catch (e) {
      debugWarn('[AFFO Background] Error clearing IndexedDB font cache:', e);
    }
    await removeLegacyStorageFontCache();
  }

  async function getCacheInfo() {
    try {
      if (!getIndexedDb()) {
        return {
          ok: true,
          count: 0,
          totalSize: 0,
          oldestTimestamp: 0,
          newestTimestamp: 0,
          backend: 'unavailable'
        };
      }
      const db = await openFontCacheDb();
      const meta = db.transaction(META, 'readonly').objectStore(META);
      const index = meta.index('timestamp');
      const [total, count, first, last] = await Promise.all([
        meta.get(TOTAL), index.count(), index.openKeyCursor(), index.openKeyCursor(null, 'prev')
      ].map(idbRequestToPromise));
      return {
        ok: true, count, totalSize: total?.size || 0,
        oldestTimestamp: first?.key || 0,
        newestTimestamp: last?.key || 0,
        backend: 'indexedDB'
      };
    } catch (e) {
      debugWarn('[AFFO Background] Error reading IndexedDB font cache info:', e);
      return {
        ok: false,
        count: 0,
        totalSize: 0,
        oldestTimestamp: 0,
        newestTimestamp: 0,
        backend: 'indexedDB',
        error: e && e.message ? e.message : String(e)
      };
    }
  }

  async function logStartupCacheStatus() {
    if (root.AFFO_DEBUG !== true) return;
    const info = await getCacheInfo();
    if (info.ok) {
      debugLog(`[AFFO Background] Startup IndexedDB font cache status: ${info.count} fonts cached, ${(info.totalSize / (1024 * 1024)).toFixed(2)}MB`);
    }
  }

  async function runCacheMaintenance(options = {}) {
    const force = !!options.force;
    const now = Date.now();
    const stored = await browser.storage.local.get(FONT_CACHE_MAINTENANCE_KEY).catch(() => ({}));
    const lastMaintenance = Number(stored && stored[FONT_CACHE_MAINTENANCE_KEY]) || 0;
    if (!force && lastMaintenance && now - lastMaintenance < CACHE_MAINTENANCE_INTERVAL_MS) {
      debugLog('[AFFO Background] Skipping recent font cache maintenance');
      return { ok: true, skipped: true, lastMaintenance };
    }

    // Claim the maintenance window before scanning. If the non-persistent
    // background is restarted mid-scan, delaying the next cleanup is harmless
    // and avoids multiple cold-start scans competing with font cache reads.
    await browser.storage.local.set({ [FONT_CACHE_MAINTENANCE_KEY]: now }).catch(() => { });
    await clearExpiredCache();
    await logStartupCacheStatus();
    return { ok: true, skipped: false, lastMaintenance: now };
  }

  function startup() {
    const maintenanceTimer = setTimeout(function() {
      runCacheMaintenance().catch(e => {
        debugWarn('[AFFO Background] Deferred font cache maintenance failed:', e);
      });
    }, CACHE_MAINTENANCE_STARTUP_DELAY_MS);
    // Node test timers expose unref(); browser timer IDs do not.
    if (maintenanceTimer && typeof maintenanceTimer.unref === 'function') maintenanceTimer.unref();
  }

  async function handleFetchMessage(msg, signal) {
    signal?.throwIfAborted();
    const url = msg.url;
    const binary = !!msg.binary;
    const key = (binary ? 'binary:' : 'text:') + url;
    let job = inFlightFetches.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { controller, users: 0 };
      inFlightFetches.set(key, job);
      job.promise = fetchResource(url, binary, controller).finally(() => {
        if (inFlightFetches.get(key) === job) inFlightFetches.delete(key);
      });
    }
    job.users++;
    if (!signal) return job.promise; // A page needs this until completion.
    return new Promise((resolve, reject) => {
      function cancel() {
        if (--job.users === 0) {
          if (inFlightFetches.get(key) === job) inFlightFetches.delete(key);
          job.controller.abort();
        }
        reject(signal.reason);
      }
      signal.addEventListener('abort', cancel, { once: true });
      job.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  }

  async function fetchResource(url, binary, controller) {
    const { signal } = controller;
    const cached = binary ? await getCachedFont(url) : getCachedTextFetch(url);
    signal.throwIfAborted();
    if (cached != null) return { ok: true, binary, data: cached, cached: true };
    const timeout = setTimeout(() => controller.abort(), AFFO_FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { credentials: 'omit', signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = binary ? await res.arrayBuffer() : await res.text();
      signal.throwIfAborted();
      if (binary) await setCachedFont(url, data);
      else setCachedTextFetch(url, data);
      return { ok: true, binary, data, cached: false };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function warmFontFace(request) {
    const fontName = String(request && request.fontName || '').trim();
    if (!fontName) return { ok: false, skipped: true, error: 'Missing fontName' };

    try {
      const css2Url = await resolveCss2Url(fontName, { fallbackWhenMissing: false });
      if (!css2Url) {
        return { ok: true, skipped: true, reason: 'not-google-font' };
      }

      const cssResponse = await handleFetchMessage({ url: css2Url, binary: false });
      if (!cssResponse || !cssResponse.ok || cssResponse.binary || !cssResponse.data) {
        return { ok: false, skipped: true, css2Url, error: 'Google Fonts CSS unavailable' };
      }

      const selection = root.AFFOFontFaceUtils.selectFontFaceWarmUrl(
        cssResponse.data,
        request.fontConfig || {}
      );
      if (!selection || !selection.url) {
        return { ok: true, skipped: true, css2Url, reason: 'no-warmable-subset' };
      }

      const binaryResponse = await handleFetchMessage({ url: selection.url, binary: true });
      if (!binaryResponse || !binaryResponse.ok || !binaryResponse.binary || !binaryResponse.data) {
        return { ok: false, skipped: true, css2Url, warmedUrl: selection.url, error: 'WOFF2 warm failed' };
      }

      return {
        ok: true,
        skipped: false,
        css2Url,
        cssCached: !!cssResponse.cached,
        fontCached: !!binaryResponse.cached,
        warmedUrl: selection.url,
        byteLength: binaryResponse.data.byteLength || 0,
        weight: selection.weight || '',
        style: selection.style || ''
      };
    } catch (e) {
      debugWarn('[AFFO Background] FontFace warm failed for ' + fontName + ':', e);
      return { ok: false, skipped: true, error: e && e.message ? e.message : String(e) };
    }
  }

  root.AFFOBackgroundFontRuntime = {
    clearCache: clearCache,
    clearExpiredCache: clearExpiredCache,
    flushCacheWrites: flushCacheWrites,
    getCacheInfo: getCacheInfo,
    getGoogleFamilyInfo,
    handleFetchMessage: handleFetchMessage,
    resetGfMetadataCache: resetGfMetadataCache,
    resolveCss2Url: resolveCss2Url,
    runCacheMaintenance: runCacheMaintenance,
    warmFontFace: warmFontFace,
    startup: startup
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.AFFOBackgroundFontRuntime;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
