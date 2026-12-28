/* global AFFOFontFaceUtils, AFFOPageFontUtils, AFFOMessaging, AFFOFontCatalog */
// Dev-mode logging: build step sets AFFO_DEBUG = false for production
var AFFO_DEBUG = true;
function affoDebugLog() {
  if (AFFO_DEBUG) console.log.apply(console, arguments);
}
function affoDebugWarn() {
  if (AFFO_DEBUG) console.warn.apply(console, arguments);
}
// Background sync/message coordinator. Font fetch/cache runtime lives in background-font-runtime.js.
const CUSTOM_FONTS_CSS_KEY = 'affoCustomFontsCss';
const APPLY_MAP_KEY = 'affoApplyMap';
const APPLY_MAP_META_KEY = 'affoApplyMapMeta';
const FAVORITES_KEY = 'affoFavorites';
const FAVORITE_TAGS_KEY = 'affoFavoriteTags';
const FAVORITES_ORDER_KEY = 'affoFavoritesOrder';
const FACEOFF_PAGE_FONT_DRAFT_KEY = 'affoFaceoffPageFontDraft';
const PAGE_FONT_STYLESHEET_FETCH_LIMIT = 12;

// Sync constants (backend-agnostic)
const SYNC_BACKEND_KEY = 'affoSyncBackend';       // 'gdrive' | 'webdav'
const SYNC_META_KEY = 'affoSyncMeta';
const SYNC_FOLDER_NAME = 'A Font Face-off';
const SYNC_MANIFEST_NAME = 'sync-manifest.json';
const SYNC_DOMAINS_NAME = 'domains.json';
const SYNC_DOMAINS_META_NAME = 'domains-meta.json';
const SYNC_FAVORITES_NAME = 'favorites.json';
const SYNC_CUSTOM_FONTS_NAME = 'custom-fonts.css';
const SYNC_KNOWN_SERIF_NAME = 'known-serif.json';
const SYNC_KNOWN_SANS_NAME = 'known-sans.json';
const SYNC_INLINE_DOMAINS_NAME = 'inline-apply-domains.json';
const SYNC_INLINE_DOMAINS_META_NAME = 'inline-apply-domains-meta.json';
const SYNC_APPLY_AFTER_PARSING_DOMAINS_NAME = 'apply-after-parsing-domains.json';
const SYNC_APPLY_AFTER_PARSING_DOMAINS_META_NAME = 'apply-after-parsing-domains-meta.json';
const APPLY_AFTER_PARSING_DOMAINS_KEY = 'affoApplyAfterParsingDomains';
const APPLY_AFTER_PARSING_DOMAINS_META_KEY = 'affoApplyAfterParsingDomainsMeta';
const DEFAULT_APPLY_AFTER_PARSING_DOMAINS = [];
const SYNC_WAITFORIT_DOMAINS_NAME = 'waitforit-domains.json';
const SYNC_WAITFORIT_DOMAINS_META_NAME = 'waitforit-domains-meta.json';
const SYNC_IGNORE_COMMENTS_DOMAINS_NAME = 'ignore-comments-domains.json';
const SYNC_IGNORE_COMMENTS_DOMAINS_META_NAME = 'ignore-comments-domains-meta.json';
const SYNC_BLOCK_JAVASCRIPT_DOMAINS_NAME = 'block-javascript-domains.json';
const SYNC_BLOCK_JAVASCRIPT_DOMAINS_META_NAME = 'block-javascript-domains-meta.json';
const SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_NAME = 'substack-beige-disabled-domains.json';
const SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_META_NAME = 'substack-beige-disabled-domains-meta.json';
const SYNC_DETECTION_SKIP_NAME = 'detection-skip-fonts.json';
const DETECTION_SKIP_KEY = 'affoDetectionSkipFonts';
const SYNC_PRESERVED_FONTS_NAME = 'preserved-fonts.json';
const SYNC_SUBSTACK_ROULETTE_NAME = 'substack-roulette.json';
const SYNC_CUSTOM_FONT_AXES_NAME = 'custom-font-axes.json';
const SYNC_MODE_MERGE = 'merge';
const SYNC_MODE_PUSH = 'push';
const SYNC_MODE_PULL = 'pull';
const KNOWN_SERIF_KEY = 'affoKnownSerif';
const KNOWN_SANS_KEY = 'affoKnownSans';
const INLINE_DOMAINS_KEY = 'affoInlineApplyDomains';
const INLINE_DOMAINS_META_KEY = 'affoInlineApplyDomainsMeta';
const WAITFORIT_DOMAINS_KEY = 'affoWaitForItDomains';
const WAITFORIT_DOMAINS_META_KEY = 'affoWaitForItDomainsMeta';
const IGNORE_COMMENTS_DOMAINS_KEY = 'affoIgnoreCommentsDomains';
const IGNORE_COMMENTS_DOMAINS_META_KEY = 'affoIgnoreCommentsDomainsMeta';
const BLOCK_JAVASCRIPT_DOMAINS_KEY = 'affoBlockJavaScriptDomains';
const BLOCK_JAVASCRIPT_DOMAINS_META_KEY = 'affoBlockJavaScriptDomainsMeta';
const SUBSTACK_BEIGE_DISABLED_DOMAINS_KEY = 'affoSubstackRouletteBeigeDisabledDomains';
const SUBSTACK_BEIGE_DISABLED_DOMAINS_META_KEY = 'affoSubstackRouletteBeigeDisabledDomainsMeta';
const PRESERVED_FONTS_KEY = 'affoPreservedFonts';
const CUSTOM_FONT_AXES_KEY = 'affoCustomFontAxes';
const SUBSTACK_ROULETTE_KEY = 'affoSubstackRoulette';
const SUBSTACK_ROULETTE_SERIF_KEY = 'affoSubstackRouletteSerif';
const SUBSTACK_ROULETTE_SANS_KEY = 'affoSubstackRouletteSans';
const SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY = 'affoSubstackRouletteLineChangeEnabled';
const SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY = 'affoSubstackRouletteLineChangeRules';
const SYNC_ALARM_NAME = 'affoPeriodicSync';
const SYNC_ALARM_PERIOD_MINUTES = 60; // 1 hour
const SYNC_OPTIONAL_DATA_COLLECTION = ['browsingActivity', 'authenticationInfo', 'technicalAndInteraction'];
const SYNC_LEGACY_DATA_CONSENT_KEY = 'affoLegacySyncDataConsent';

// Google Drive constants
const GDRIVE_TOKENS_KEY = 'affoGDriveTokens';
const GDRIVE_AUTH_STATUS_KEY = 'affoGDriveAuthStatus';
const GDRIVE_FOLDER_SUFFIX_KEY = 'affoGDriveFolderSuffix';
// GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET are loaded from gdrive-config.js (gitignored)
const GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GDRIVE_API = 'https://www.googleapis.com/drive/v3';
const GDRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
// Loopback redirect URIs (native app OAuth flow) — intercepted via webRequest.
// Some desktop Firefox + Google account combinations fail on one host and succeed on the other.
const GDRIVE_REDIRECT_URIS = [
  'http://127.0.0.1:45678/',
  'http://localhost:45678/'
];

// WebDAV constants
const WEBDAV_CONFIG_KEY = 'affoWebDavConfig';     // { serverUrl, username, password, anonymous }
const WEBDAV_FOLDER_SUFFIX_KEY = 'affoWebDavFolderSuffix';

let syncQueue = Promise.resolve();
let syncMetaQueue = Promise.resolve();
// Records the values sync itself writes to storage, so the storage.onChanged
// listener can tell its own writes apart from genuine user edits. A plain
// "are we currently writing?" flag is unreliable because the ordering between
// storage.local.set() resolving and onChanged dispatching is not guaranteed.
const syncWrittenSignatures = new Map(); // storageKey -> array of JSON value signatures

// Cached folder ID (cleared on background script restart)
let cachedAppFolderId = null;

const srouletteInsertedCssByTab = new Map();
const srouletteCssQueues = new Map();

// Session storage survives MV3 worker suspension, but not a browser restart.
// Serialize changes per tab so simultaneous Serif/Sans/Mono updates do not
// overwrite each other's tracking data.
function withSrouletteCssTracking(tabId, operation) {
  const previous = srouletteCssQueues.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const session = browser.storage.session;
    const key = `affoSrouletteInsertedCss:${tabId}`;
    if (session) {
      const stored = await session.get(key);
      if (stored[key]) srouletteInsertedCssByTab.set(tabId, stored[key]);
      else srouletteInsertedCssByTab.delete(tabId);
    }
    try {
      return await operation();
    } finally {
      if (session) {
        const tracked = srouletteInsertedCssByTab.get(tabId);
        if (tracked) await session.set({ [key]: tracked });
        else await session.remove(key);
      }
    }
  });
  srouletteCssQueues.set(tabId, next);
  return next.finally(() => {
    if (srouletteCssQueues.get(tabId) === next) srouletteCssQueues.delete(tabId);
  });
}

let blockJavaScriptDomains = AFFOBlockJavascriptUtils.DEFAULT_DOMAINS.slice();
const blockJavaScriptDomainsReady = browser.storage.local.get(BLOCK_JAVASCRIPT_DOMAINS_KEY).then((data) => {
  blockJavaScriptDomains = Array.isArray(data[BLOCK_JAVASCRIPT_DOMAINS_KEY])
    ? AFFOBlockJavascriptUtils.normalizeDomains(data[BLOCK_JAVASCRIPT_DOMAINS_KEY])
    : AFFOBlockJavascriptUtils.DEFAULT_DOMAINS.slice();
}).catch((error) => {
  affoDebugWarn('[AFFO Background] Failed to load Block JavaScript domains:', error);
});

async function applyBlockJavaScriptPolicy(details) {
  await blockJavaScriptDomainsReady;
  const response = AFFOBlockJavascriptUtils.buildBlockingResponse(details, blockJavaScriptDomains);
  if (response.responseHeaders) {
    affoDebugLog('[AFFO Background] Blocking page JavaScript on:', details.url);
  }
  return response;
}

async function updateBlockJavaScriptDynamicRule() {
  if (!browser.declarativeNetRequest || !browser.declarativeNetRequest.updateDynamicRules) return;
  const rule = AFFOBlockJavascriptUtils.buildDynamicRule(blockJavaScriptDomains);
  await browser.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [AFFOBlockJavascriptUtils.DNR_RULE_ID],
    addRules: rule ? [rule] : []
  });
}

// Firefox keeps blocking webRequest; the Chromium build declares DNR instead.
const usesBlockingWebRequest = (browser.runtime.getManifest().permissions || []).includes('webRequestBlocking');
if (usesBlockingWebRequest) {
  if (browser.webRequest && browser.webRequest.onHeadersReceived) {
    browser.webRequest.onHeadersReceived.addListener(
      applyBlockJavaScriptPolicy,
      { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
      ['blocking', 'responseHeaders']
    );
  }
} else {
  blockJavaScriptDomainsReady.then(updateBlockJavaScriptDynamicRule).catch((error) => {
    affoDebugWarn('[AFFO Background] Failed to update Block JavaScript dynamic rule:', error);
  });
}

function sanitizeTimestamp(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function sanitizeSyncItem(rawItem) {
  const item = (rawItem && typeof rawItem === 'object') ? rawItem : {};
  const modified = sanitizeTimestamp(item.modified);
  const deletedAt = sanitizeTimestamp(item.deletedAt);
  const remoteRev = (typeof item.remoteRev === 'string' && item.remoteRev.trim())
    ? item.remoteRev.trim()
    : null;
  const result = deletedAt > 0 && deletedAt >= modified
    ? { modified: deletedAt, deletedAt } : { modified };
  if (remoteRev) result.remoteRev = remoteRev;
  if (typeof item.remoteHash === 'string' && /^(missing|sha256:[a-f0-9]{64})$/.test(item.remoteHash)) {
    result.remoteHash = item.remoteHash;
  }
  return result;
}

function sanitizeSyncContainer(raw) {
  const source = (raw && typeof raw === 'object') ? raw : {};
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    out[key] = sanitizeSyncItem(value);
  }
  return out;
}

function sanitizeApplyMap(rawMap) {
  const source = (rawMap && typeof rawMap === 'object') ? rawMap : {};
  const out = {};
  for (const origin of Object.keys(source).sort()) {
    const value = source[origin];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[origin] = value;
    }
  }
  return out;
}

function sanitizeApplyMapMeta(rawMeta) {
  const source = (rawMeta && typeof rawMeta === 'object') ? rawMeta : {};
  const maybeByOrigin = (source.byOrigin && typeof source.byOrigin === 'object')
    ? source.byOrigin
    : source;
  const byOrigin = {};
  for (const origin of Object.keys(maybeByOrigin).sort()) {
    const item = sanitizeSyncItem(maybeByOrigin[origin]);
    if (item.modified > 0) {
      byOrigin[origin] = item;
    }
  }
  return {
    version: 1,
    byOrigin
  };
}

function getApplyMapMetaMaxModified(metaByOrigin) {
  let max = 0;
  for (const item of Object.values(metaByOrigin || {})) {
    const modified = sanitizeSyncItem(item).modified;
    if (modified > max) max = modified;
  }
  return max;
}

function compareSyncItems(localItemRaw, remoteItemRaw) {
  const local = sanitizeSyncItem(localItemRaw);
  const remote = sanitizeSyncItem(remoteItemRaw);

  if (local.modified > remote.modified) return 1;
  if (remote.modified > local.modified) return -1;

  const localDeletedAt = sanitizeTimestamp(local.deletedAt);
  const remoteDeletedAt = sanitizeTimestamp(remote.deletedAt);
  if (localDeletedAt > remoteDeletedAt) return 1;
  if (remoteDeletedAt > localDeletedAt) return -1;
  if (localDeletedAt > 0 && remoteDeletedAt === 0) return 1;
  if (remoteDeletedAt > 0 && localDeletedAt === 0) return -1;
  return 0;
}

function jsonEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isSroulettePool(value) {
  return AFFOSroulette.isPool(value);
}

// Keep popup/Quick Pick CSS removable after the popup closes or the MV3 worker
// restarts. Each tab has its own session key; the existing tab queue serializes writes.
function pageCssSessionKey(tabId) {
  return 'affoPageCss:' + tabId;
}

async function updateTrackedPageCss(tabId, css, insert) {
  return withSrouletteCssTracking(tabId, async () => {
    const key = pageCssSessionKey(tabId);
    const data = await browser.storage.session.get(key);
    const rules = new Set(data[key] || []);
    if (insert) {
      await browser.scripting.insertCSS({ target: { tabId }, css, origin: 'USER' });
      rules.add(css);
    } else {
      await browser.scripting.removeCSS({ target: { tabId }, css, origin: 'USER' });
      rules.delete(css);
    }
    await browser.storage.session.set({ [key]: Array.from(rules) });
  });
}

function insertTrackedPageCss(tabId, css) {
  return updateTrackedPageCss(tabId, css, true);
}

async function clearTrackedPageCss(tabId) {
  await withSrouletteCssTracking(tabId, async () => {
    const key = pageCssSessionKey(tabId);
    const data = await browser.storage.session.get(key);
    for (const css of data[key] || []) {
      await browser.scripting.removeCSS({ target: { tabId }, css, origin: 'USER' });
    }
    await browser.storage.session.remove(key);
    await removeTrackedSrouletteCssNow(tabId);
  });
}

function isSrouletteTarget(value) {
  return AFFOSroulette.isTarget(value);
}

function isSrouletteCssTarget(value) {
  return AFFOSroulette.isCssTarget(value);
}

function clearSrouletteIntentForTarget(entry, target) {
  AFFOSroulette.clearIntent(entry, target);
}

function setSrouletteIntentForTarget(entry, target, pool) {
  return AFFOSroulette.setIntent(entry, target, pool);
}

function removeTrackedSrouletteCss(tabId, targets) {
  return withSrouletteCssTracking(tabId, () => removeTrackedSrouletteCssNow(tabId, targets));
}

async function removeTrackedSrouletteCssNow(tabId, targets) {
  if (tabId == null) return;
  const tracked = srouletteInsertedCssByTab.get(tabId);
  if (!tracked) return;

  const trackedTargets = Array.isArray(targets) && targets.length
    ? targets.filter(isSrouletteCssTarget)
    : Object.keys(tracked).filter(isSrouletteCssTarget);

  for (const target of trackedTargets) {
    const css = tracked[target];
    if (!css) continue;
    for (const origin of ['AUTHOR', 'USER']) {
      try {
        await browser.scripting.removeCSS({ target: { tabId }, css, origin });
      } catch (e) {
        affoDebugLog('[AFFO Background] Sroulette removeCSS note:', e.message);
      }
    }
    delete tracked[target];
  }

  if (!tracked.serif && !tracked.sans && !tracked.mono) {
    srouletteInsertedCssByTab.delete(tabId);
  }
}

function insertTrackedSrouletteCss(tabId, target, css) {
  return withSrouletteCssTracking(tabId, () => insertTrackedSrouletteCssNow(tabId, target, css));
}

async function insertTrackedSrouletteCssNow(tabId, target, css) {
  if (tabId == null || !isSrouletteCssTarget(target) || typeof css !== 'string' || !css.trim()) {
    return false;
  }

  await removeTrackedSrouletteCssNow(tabId, [target]);
  await browser.scripting.insertCSS({ target: { tabId }, css, origin: 'AUTHOR' });
  await browser.scripting.insertCSS({ target: { tabId }, css, origin: 'USER' });

  let tracked = srouletteInsertedCssByTab.get(tabId);
  if (!tracked) {
    tracked = {};
    srouletteInsertedCssByTab.set(tabId, tracked);
  }
  tracked[target] = css;
  return true;
}

try {
  if (browser.tabs && browser.tabs.onRemoved) {
    browser.tabs.onRemoved.addListener(tabId => {
      browser.storage.session.remove(pageCssSessionKey(tabId)).catch(() => {});
      withSrouletteCssTracking(tabId, () => {
        srouletteInsertedCssByTab.delete(tabId);
      }).catch(error => affoDebugWarn('[AFFO Background] CSS tracking cleanup failed:', error));
    });
  }
} catch (_) {}

function getAffoBrowserActionOriginFromUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.hostname || '';
  } catch (_) {
    return '';
  }
}

function getAffoBrowserActionTitleForTab(tab, applyMap) {
  const origin = getAffoBrowserActionOriginFromUrl(tab && tab.url);
  const domainData = origin ? globalThis.AFFOScopeUtils.getEntry(applyMap, tab.url) : null;
  const formatter = typeof globalThis !== 'undefined' && typeof globalThis.formatAffoBrowserActionTitle === 'function'
    ? globalThis.formatAffoBrowserActionTitle
    : null;
  if (formatter) {
    return formatter(domainData);
  }
  return 'A Font Face-off';
}

function canSetAffoBrowserActionTitle() {
  return browser &&
    browser.action &&
    typeof browser.action.setTitle === 'function';
}

function sanitizeApplyMapForTitle(rawMap) {
  return (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) ? rawMap : {};
}

async function getAffoApplyMapForTitle() {
  const data = await browser.storage.local.get(APPLY_MAP_KEY);
  return sanitizeApplyMapForTitle(data && data[APPLY_MAP_KEY]);
}

async function updateAffoBrowserActionTitleForTab(tab, applyMap = null) {
  if (!canSetAffoBrowserActionTitle() || !tab || tab.id == null) return false;
  const map = applyMap || await getAffoApplyMapForTitle();
  const title = getAffoBrowserActionTitleForTab(tab, map);
  await browser.action.setTitle({ tabId: tab.id, title });
  return true;
}

async function updateAffoBrowserActionTitleForTabId(tabId) {
  if (tabId == null || !browser.tabs || typeof browser.tabs.get !== 'function') return false;
  try {
    const tab = await browser.tabs.get(tabId);
    return updateAffoBrowserActionTitleForTab(tab);
  } catch (e) {
    affoDebugWarn('[AFFO Background] Failed to update browser action title for tab:', e);
    return false;
  }
}

async function updateAffoBrowserActionTitleForActiveTabs() {
  if (!canSetAffoBrowserActionTitle() || !browser.tabs || typeof browser.tabs.query !== 'function') return false;
  try {
    const tabs = await browser.tabs.query({ active: true });
    if (!tabs || !tabs.length) return false;
    const applyMap = await getAffoApplyMapForTitle();
    await Promise.all(tabs.map(tab => updateAffoBrowserActionTitleForTab(tab, applyMap)));
    return true;
  } catch (e) {
    affoDebugWarn('[AFFO Background] Failed to update active browser action titles:', e);
    return false;
  }
}

function initAffoBrowserActionTitleUpdates() {
  try {
    if (browser.tabs && browser.tabs.onActivated) {
      browser.tabs.onActivated.addListener(info => {
        updateAffoBrowserActionTitleForTabId(info && info.tabId);
      });
    }
    if (browser.tabs && browser.tabs.onUpdated) {
      browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
        if (changeInfo && changeInfo.url) {
          browser.tabs.sendMessage(tabId, { type: 'affoRefreshPathScope' }).catch(() => {});
        }
        if (changeInfo && changeInfo.url && tab && tab.active) {
          updateAffoBrowserActionTitleForTab(tab);
        } else if (changeInfo && changeInfo.url && tabId != null) {
          updateAffoBrowserActionTitleForTabId(tabId);
        }
      });
    }
    if (browser.windows && browser.windows.onFocusChanged) {
      browser.windows.onFocusChanged.addListener(() => {
        updateAffoBrowserActionTitleForActiveTabs();
      });
    }
    updateAffoBrowserActionTitleForActiveTabs();
  } catch (e) {
    affoDebugWarn('[AFFO Background] Failed to initialize browser action title updates:', e);
  }
}

if (typeof self !== 'undefined') {
  self.affoGetBrowserActionTitleForTab = getAffoBrowserActionTitleForTab;
  self.affoUpdateBrowserActionTitleForTab = updateAffoBrowserActionTitleForTab;
  self.affoUpdateBrowserActionTitleForActiveTabs = updateAffoBrowserActionTitleForActiveTabs;
} else if (typeof globalThis !== 'undefined') {
  globalThis.affoGetBrowserActionTitleForTab = getAffoBrowserActionTitleForTab;
  globalThis.affoUpdateBrowserActionTitleForTab = updateAffoBrowserActionTitleForTab;
  globalThis.affoUpdateBrowserActionTitleForActiveTabs = updateAffoBrowserActionTitleForActiveTabs;
}

initAffoBrowserActionTitleUpdates();

async function markApplyMapOriginsModified(change) {
  const oldMap = sanitizeApplyMap(change && change.oldValue);
  const newMap = sanitizeApplyMap(change && change.newValue);
  const allOrigins = new Set([...Object.keys(oldMap), ...Object.keys(newMap)]);
  const changedOrigins = [];
  for (const origin of allOrigins) {
    if (!jsonEqual(oldMap[origin], newMap[origin])) {
      changedOrigins.push(origin);
    }
  }
  if (!changedOrigins.length) return false;

  const now = Date.now();
  const stored = await browser.storage.local.get(APPLY_MAP_META_KEY);
  const nextMeta = sanitizeApplyMapMeta(stored[APPLY_MAP_META_KEY]);

  for (const origin of changedOrigins.sort()) {
    if (Object.prototype.hasOwnProperty.call(newMap, origin)) {
      nextMeta.byOrigin[origin] = { modified: now };
    } else {
      nextMeta.byOrigin[origin] = { modified: now, deletedAt: now };
    }
  }

  await browser.storage.local.set({ [APPLY_MAP_META_KEY]: nextMeta });
  await queueSyncMetaMutation((meta) => {
    setModified(meta.items, SYNC_DOMAINS_NAME, now);
    setModified(meta.items, SYNC_DOMAINS_META_NAME, now);
  });
  return true;
}

function sanitizeDomainOriginArray(rawArray) {
  if (!Array.isArray(rawArray)) return [];
  const uniq = new Set();
  for (const item of rawArray) {
    const origin = (typeof item === 'string') ? item.trim() : '';
    if (origin) uniq.add(origin);
  }
  return Array.from(uniq).sort();
}

function sanitizeDomainOriginMeta(rawMeta) {
  return sanitizeApplyMapMeta(rawMeta);
}

function seedDomainMetaFromArray(meta, origins, fallbackModified, now) {
  const modified = sanitizeTimestamp(fallbackModified) || now;
  for (const origin of origins) {
    if (!meta.byOrigin[origin]) {
      meta.byOrigin[origin] = { modified };
    }
  }
}

function mergeDomainOriginMeta(localMeta, remoteMeta) {
  const allOrigins = new Set([
    ...Object.keys(localMeta.byOrigin),
    ...Object.keys(remoteMeta.byOrigin)
  ]);
  const mergedByOrigin = {};

  for (const origin of Array.from(allOrigins).sort()) {
    const localItem = localMeta.byOrigin[origin] || null;
    const remoteItem = remoteMeta.byOrigin[origin] || null;
    const cmp = compareSyncItems(localItem, remoteItem);
    const winning = sanitizeSyncItem(
      cmp < 0 || (cmp === 0 && remoteItem)
        ? remoteItem
        : localItem
    );
    if (winning.modified > 0) {
      if (sanitizeTimestamp(winning.deletedAt) > 0) {
        mergedByOrigin[origin] = { modified: winning.modified, deletedAt: winning.deletedAt };
      } else {
        mergedByOrigin[origin] = { modified: winning.modified };
      }
    }
  }

  const mergedMeta = { version: 1, byOrigin: mergedByOrigin };
  const mergedOrigins = Object.keys(mergedByOrigin).filter((origin) => !sanitizeTimestamp(mergedByOrigin[origin].deletedAt)).sort();
  return { mergedMeta, mergedOrigins };
}

async function markDomainOriginArrayModified(change, options) {
  const {
    localMetaStorageKey,
    syncArrayFilename,
    syncMetaFilename
  } = options;
  const oldOrigins = sanitizeDomainOriginArray(change && change.oldValue);
  const newOrigins = sanitizeDomainOriginArray(change && change.newValue);
  const allOrigins = new Set([...oldOrigins, ...newOrigins]);
  const oldSet = new Set(oldOrigins);
  const newSet = new Set(newOrigins);
  const changedOrigins = [];
  for (const origin of allOrigins) {
    if (oldSet.has(origin) !== newSet.has(origin)) {
      changedOrigins.push(origin);
    }
  }
  if (!changedOrigins.length) return false;

  const now = Date.now();
  const stored = await browser.storage.local.get(localMetaStorageKey);
  const nextMeta = sanitizeDomainOriginMeta(stored[localMetaStorageKey]);
  for (const origin of changedOrigins.sort()) {
    if (newSet.has(origin)) {
      nextMeta.byOrigin[origin] = { modified: now };
    } else {
      nextMeta.byOrigin[origin] = { modified: now, deletedAt: now };
    }
  }
  await browser.storage.local.set({ [localMetaStorageKey]: nextMeta });
  await queueSyncMetaMutation((meta) => {
    setModified(meta.items, syncArrayFilename, now);
    setModified(meta.items, syncMetaFilename, now);
  });
  return true;
}

function setModified(items, itemKey, modified, options = {}) {
  const explicitRemoteRev = Object.prototype.hasOwnProperty.call(options, 'remoteRev');
  const remoteRev = explicitRemoteRev
    ? ((typeof options.remoteRev === 'string' && options.remoteRev.trim()) ? options.remoteRev.trim() : null)
    : ((typeof (items[itemKey] && items[itemKey].remoteRev) === 'string' && items[itemKey].remoteRev.trim())
      ? items[itemKey].remoteRev.trim()
      : null);
  const next = { modified };
  if (remoteRev) next.remoteRev = remoteRev;
  const remoteHash = Object.prototype.hasOwnProperty.call(options, 'remoteHash')
    ? options.remoteHash : items[itemKey] && items[itemKey].remoteHash;
  if (remoteHash) next.remoteHash = remoteHash;
  items[itemKey] = next;
}

function normalizeSyncMode(mode) {
  if (mode === SYNC_MODE_PUSH || mode === SYNC_MODE_PULL) return mode;
  return SYNC_MODE_MERGE;
}

function createForcedDomainMeta(activeOrigins, deletedOrigins, modified, localMeta, remoteMeta, unchanged) {
  // A device that was offline during a deletion still needs the tombstone.
  const byOrigin = {};
  for (const meta of [localMeta, remoteMeta]) {
    for (const [origin, item] of Object.entries(meta.byOrigin)) {
      if (item.deletedAt && item.modified > (byOrigin[origin]?.modified || 0)) byOrigin[origin] = item;
    }
  }
  for (const origin of Array.from(new Set(activeOrigins || [])).sort()) {
    const previous = remoteMeta.byOrigin[origin];
    byOrigin[origin] = previous?.modified && !previous.deletedAt && unchanged(origin) ? previous : { modified };
  }
  for (const origin of Array.from(new Set(deletedOrigins || [])).sort()) {
    byOrigin[origin] = { modified, deletedAt: modified };
  }
  return { version: 1, byOrigin };
}



function buildRemoteRevision(file) {
  if (!file || !file.id) return null;
  const version = String(file.version || '').trim();
  if (version && /^[0-9]+$/.test(version)) {
    return `${String(file.id)}:v${version}`;
  }
  const modified = sanitizeTimestamp(Date.parse(file.modifiedTime));
  if (!modified) return null;
  return `${String(file.id)}:${modified}`;
}

function parseRemoteRevision(remoteRev) {
  const raw = (typeof remoteRev === 'string') ? remoteRev.trim() : '';
  if (!raw) return null;

  const idx = raw.lastIndexOf(':');
  if (idx <= 0 || idx === raw.length - 1) return null;

  const fileId = raw.slice(0, idx);
  const token = raw.slice(idx + 1);
  if (/^v[0-9]+$/.test(token)) {
    return { raw, fileId, kind: 'version', value: token.slice(1) };
  }
  if (/^[0-9]+$/.test(token)) {
    return { raw, fileId, kind: 'mtime', value: Number(token) };
  }
  return { raw, fileId, kind: 'opaque', value: token };
}

function getExpectedRemoteRevision(itemState) {
  return (typeof (itemState && itemState.remoteRev) === 'string' && itemState.remoteRev.trim())
    ? itemState.remoteRev.trim()
    : null;
}

function getPushExpectedRemoteRevision(itemState, options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'expectedRemoteRev')) {
    return (typeof options.expectedRemoteRev === 'string' && options.expectedRemoteRev.trim())
      ? options.expectedRemoteRev.trim()
      : null;
  }
  return getExpectedRemoteRevision(itemState);
}

async function ensureRemoteRevisionUnchanged(itemState, filename, folderId) {
  const expectedRemoteRev = getExpectedRemoteRevision(itemState);
  if (!expectedRemoteRev) {
    return { ok: true, expectedRemoteRev: null, currentRemoteRev: null };
  }
  const expected = parseRemoteRevision(expectedRemoteRev);
  if (!expected) {
    return { ok: true, expectedRemoteRev, currentRemoteRev: null, legacyWeakRev: true };
  }

  const latest = await findFile(filename, folderId);
  if (!latest) {
    return { ok: false, expectedRemoteRev, currentRemoteRev: null };
  }

  const currentRemoteRev = buildRemoteRevision(latest);
  if (String(latest.id) !== expected.fileId) {
    return { ok: false, expectedRemoteRev, currentRemoteRev: currentRemoteRev || null };
  }

  if (expected.kind === 'version') {
    const currentVersion = String(latest.version || '').trim();
    if (!currentVersion || currentVersion !== expected.value) {
      return { ok: false, expectedRemoteRev, currentRemoteRev: currentRemoteRev || null };
    }
    return { ok: true, expectedRemoteRev, currentRemoteRev };
  }

  // Legacy timestamp-based revisions were coarse and can drift subtly across APIs.
  // Treat them as weak hints to avoid false conflict failures and upgrade to version-based revisions on next write.
  if (expected.kind === 'mtime') {
    return { ok: true, expectedRemoteRev, currentRemoteRev, legacyWeakRev: true };
  }

  if (!currentRemoteRev || currentRemoteRev !== expectedRemoteRev) {
    return { ok: false, expectedRemoteRev, currentRemoteRev: currentRemoteRev || null };
  }
  return { ok: true, expectedRemoteRev, currentRemoteRev };
}

function assertRemoteRevisionUnchanged(checkResult, filename) {
  if (checkResult.ok) return;
  if (checkResult.currentRemoteRev) {
    throw new Error(
      `Remote revision changed for ${filename}; expected ${checkResult.expectedRemoteRev} but found ${checkResult.currentRemoteRev}`
    );
  }
  throw new Error(`Remote revision changed for ${filename}; expected ${checkResult.expectedRemoteRev} but file is missing`);
}

function escapeGDriveQueryLiteral(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'");
}

function pickNewerSyncItem(currentItem, nextItem) {
  const current = sanitizeSyncItem(currentItem);
  const next = sanitizeSyncItem(nextItem);
  const currentModified = sanitizeTimestamp(current.modified);
  const nextModified = sanitizeTimestamp(next.modified);
  if (nextModified > currentModified) return next;
  if (currentModified > nextModified) return current;

  const currentDeletedAt = sanitizeTimestamp(current.deletedAt);
  const nextDeletedAt = sanitizeTimestamp(next.deletedAt);
  if (nextDeletedAt > currentDeletedAt) return next;
  if (currentDeletedAt > nextDeletedAt) return current;
  if (nextDeletedAt > 0 && currentDeletedAt === 0) return next;
  if (currentDeletedAt > 0 && nextDeletedAt === 0) return current;
  return next;
}

function mergeSyncMeta(baseMeta, nextMeta) {
  const base = {
    lastSync: sanitizeTimestamp(baseMeta && baseMeta.lastSync),
    items: sanitizeSyncContainer(baseMeta && baseMeta.items)
  };
  const next = {
    lastSync: sanitizeTimestamp(nextMeta && nextMeta.lastSync),
    items: sanitizeSyncContainer(nextMeta && nextMeta.items)
  };
  const items = Object.assign({}, base.items);
  for (const [itemKey, nextItem] of Object.entries(next.items)) {
    items[itemKey] = pickNewerSyncItem(items[itemKey], nextItem);
  }
  return {
    lastSync: Math.max(base.lastSync, next.lastSync),
    items
  };
}

function queueSyncMetaMutation(mutator) {
  const queued = syncMetaQueue.then(async () => {
    const meta = await getLocalSyncMeta();
    await mutator(meta);
    await saveLocalSyncMeta(meta);
    return meta;
  });
  syncMetaQueue = queued.catch(() => { });
  return queued;
}

async function mergeAndSaveLocalSyncMeta(nextMeta, options = {}) {
  const overwriteBaselineItems = options.overwriteBaselineItems
    ? sanitizeSyncContainer(options.overwriteBaselineItems)
    : null;
  await queueSyncMetaMutation((currentMeta) => {
    if (nextMeta.remoteScope && currentMeta.remoteScope !== nextMeta.remoteScope) {
      throw syncRetryError('Sync destination changed during sync');
    }
    const currentItemsBeforeMerge = sanitizeSyncContainer(currentMeta.items);
    const merged = mergeSyncMeta(currentMeta, nextMeta);
    if (overwriteBaselineItems) {
      const nextItems = sanitizeSyncContainer(nextMeta && nextMeta.items);
      for (const [itemKey, nextItem] of Object.entries(nextItems)) {
        // A forced sync or an identical favorites merge can acknowledge an
        // older timestamp. Preserve concurrent local edits.
        if (!Object.hasOwn(overwriteBaselineItems, itemKey)) continue;
        if (jsonEqual(currentItemsBeforeMerge[itemKey], overwriteBaselineItems[itemKey])) {
          merged.items[itemKey] = nextItem;
        }
      }
    }
    // A local edit advances `modified`, but does not undo a successful remote
    // read/write. Keep its revision and content baseline together, independently
    // of which local timestamp wins. Failed uploads retain only a baseline we
    // actually read, never the revision or hash of the attempted upload.
    for (const itemKey of options.observedRemoteItems || []) {
      for (const key of ['remoteRev', 'remoteHash']) {
        delete merged.items[itemKey][key];
        if (nextMeta.items[itemKey][key]) merged.items[itemKey][key] = nextMeta.items[itemKey][key];
      }
    }
    if (options.observedRemoteItems?.has(SYNC_FAVORITES_NAME)) {
      currentMeta.favoritesBaseline = nextMeta.favoritesBaseline;
    }
    currentMeta.lastSync = merged.lastSync;
    currentMeta.items = merged.items;
  });
}

function recordSyncWrite(key, value) {
  let queue = syncWrittenSignatures.get(key);
  if (!queue) {
    queue = [];
    syncWrittenSignatures.set(key, queue);
  }
  queue.push(JSON.stringify(value));
}

function unrecordSyncWrite(key, value) {
  const queue = syncWrittenSignatures.get(key);
  if (!queue) return;
  const idx = queue.indexOf(JSON.stringify(value));
  if (idx !== -1) queue.splice(idx, 1);
  if (!queue.length) syncWrittenSignatures.delete(key);
}

// Returns true (and consumes the record) when this change matches a value that
// sync just wrote, so it can be ignored instead of echoed back as a user edit.
function consumeSyncWrite(key, change) {
  const queue = syncWrittenSignatures.get(key);
  if (!queue || !queue.length) return false;
  const idx = queue.indexOf(JSON.stringify(change && change.newValue));
  if (idx === -1) return false;
  queue.splice(idx, 1);
  if (!queue.length) syncWrittenSignatures.delete(key);
  return true;
}

function syncRetryError(message) {
  const error = new Error(message);
  error.syncRetry = true;
  return error;
}

async function setStorageDuringSync(values, expectedValues, expectedScope, retryLocalChanges = true) {
  // Pulling a legacy file restores implicit first-five membership.
  if (values[FAVORITES_KEY] && !values[FAVORITE_TAGS_KEY] && expectedValues?.[FAVORITE_TAGS_KEY]) {
    values = { ...values, [FAVORITE_TAGS_KEY]: {} };
  }
  const keys = Object.keys(values);
  // Only record keys whose value actually changes: those are exactly the ones
  // that emit onChanged. Recording an unchanged key would leak a signature that
  // never gets consumed (and could later suppress a genuine user edit). Unchanged
  // keys are filtered by the storageValueChanged guard in the listener anyway.
  const existing = await browser.storage.local.get(expectedScope ? [...keys, SYNC_META_KEY] : keys);
  if (expectedScope && existing[SYNC_META_KEY]?.remoteScope !== expectedScope) {
    throw syncRetryError('Sync destination changed during sync');
  }
  if (expectedValues && keys.some((key) => !jsonEqual(existing[key], expectedValues[key]))) {
    const error = syncRetryError('Local settings changed during sync; keeping the local edits');
    error.syncRetry = retryLocalChanges;
    throw error;
  }
  const recorded = [];
  for (const [key, value] of Object.entries(values)) {
    if (JSON.stringify(existing[key]) !== JSON.stringify(value)) {
      recordSyncWrite(key, value);
      recorded.push([key, value]);
    }
  }
  try {
    await browser.storage.local.set(values);
  } catch (e) {
    // The write failed, so no onChanged will arrive to consume these records.
    for (const [key, value] of recorded) unrecordSyncWrite(key, value);
    throw e;
  }
}

// ─── Google Drive: OAuth & Token Management ────────────────────────────

async function getGDriveTokens() {
  const data = await browser.storage.local.get(GDRIVE_TOKENS_KEY);
  return data[GDRIVE_TOKENS_KEY] || null;
}

async function getGDriveAuthStatus() {
  const data = await browser.storage.local.get(GDRIVE_AUTH_STATUS_KEY);
  return data[GDRIVE_AUTH_STATUS_KEY] || null;
}

async function saveGDriveAuthStatus(status) {
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    await browser.storage.local.remove(GDRIVE_AUTH_STATUS_KEY);
    return;
  }
  await browser.storage.local.set({ [GDRIVE_AUTH_STATUS_KEY]: status });
}

async function clearGDriveAuthStatus() {
  await browser.storage.local.remove(GDRIVE_AUTH_STATUS_KEY);
}

async function saveGDriveTokens(tokens) {
  await browser.storage.local.set({ [GDRIVE_TOKENS_KEY]: tokens });
  await clearGDriveAuthStatus();
}

async function isGDriveConfigured() {
  const tokens = await getGDriveTokens();
  return !!(tokens && tokens.accessToken && tokens.refreshToken);
}

let _refreshPromise = null;

function parseOAuthErrorResponse(text) {
  if (!text) {
    return { raw: '', error: '', errorDescription: '', errorSubtype: '' };
  }
  try {
    const parsed = JSON.parse(text);
    return {
      raw: text,
      error: parsed && parsed.error ? String(parsed.error) : '',
      errorDescription: parsed && parsed.error_description ? String(parsed.error_description) : '',
      errorSubtype: parsed && parsed.error_subtype ? String(parsed.error_subtype) : ''
    };
  } catch (_) {
    return { raw: text, error: '', errorDescription: '', errorSubtype: '' };
  }
}

function buildGDriveReconnectMessage(oauthError) {
  const detail = oauthError.errorDescription || oauthError.error || 'refresh token revoked';
  const subtype = oauthError.errorSubtype ? `; subtype: ${oauthError.errorSubtype}` : '';
  return `Google Drive authorization expired (${detail}${subtype}). Reconnect Google Drive.`;
}

function buildGDriveReconnectStatus(oauthError) {
  return {
    state: 'reconnect_required',
    reason: oauthError.error || 'invalid_grant',
    detail: oauthError.errorDescription || oauthError.error || 'refresh token revoked',
    errorSubtype: oauthError.errorSubtype || '',
    updatedAt: Date.now(),
    message: buildGDriveReconnectMessage(oauthError)
  };
}

async function clearGDriveTokens(options = {}) {
  const authStatus = options.authStatus || null;
  if (authStatus) {
    await browser.storage.local.set({ [SYNC_BACKEND_KEY]: 'gdrive' });
    await saveGDriveAuthStatus(authStatus);
  } else {
    await clearGDriveAuthStatus();
  }
  await browser.storage.local.remove(GDRIVE_TOKENS_KEY);
  cachedAppFolderId = null;
  await stopSyncAlarm();
}

async function refreshAccessToken() {
  if (_refreshPromise) return _refreshPromise;
  _refreshPromise = _doRefreshAccessToken();
  return _refreshPromise.finally(() => { _refreshPromise = null; });
}

async function _doRefreshAccessToken() {
  const tokens = await getGDriveTokens();
  if (!tokens || !tokens.refreshToken) {
    throw new Error('No refresh token available — please reconnect Google Drive');
  }
  const body = new URLSearchParams({
    client_id: GDRIVE_CLIENT_ID,
    client_secret: GDRIVE_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: tokens.refreshToken
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    credentials: 'omit'
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const oauthError = parseOAuthErrorResponse(errText);
    if (oauthError.error === 'invalid_grant') {
      const authStatus = buildGDriveReconnectStatus(oauthError);
      await clearGDriveTokens({ authStatus });
      throw new Error(authStatus.message);
    }
    throw new Error(`Token refresh failed (${res.status}): ${errText}`);
  }
  const data = await res.json();
  if (!data || !data.access_token) {
    throw new Error('Token refresh failed: missing access token in response');
  }
  const updated = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || tokens.refreshToken,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000
  };
  await saveGDriveTokens(updated);
  return updated;
}

async function gdriveFetch(url, options = {}) {
  if (!navigator.onLine) {
    throw new Error('Device is offline');
  }

  let tokens = await getGDriveTokens();
  if (!tokens || !tokens.accessToken) {
    const authStatus = await getGDriveAuthStatus();
    if (authStatus && authStatus.state === 'reconnect_required' && authStatus.message) {
      throw new Error(authStatus.message);
    }
    throw new Error('Google Drive not connected');
  }

  // Proactively refresh if token is expired or about to expire (1 minute buffer)
  if (tokens.expiresAt && Date.now() > tokens.expiresAt - 60000) {
    tokens = await refreshAccessToken();
  }

  const doFetch = async (accessToken) => {
    const headers = Object.assign({}, options.headers || {}, {
      Authorization: `Bearer ${accessToken}`
    });
    return fetch(url, Object.assign({}, options, { headers, credentials: 'omit' }));
  };

  let res = await doFetch(tokens.accessToken);

  // On 401, try refresh once
  if (res.status === 401) {
    tokens = await refreshAccessToken();
    res = await doFetch(tokens.accessToken);
  }

  // On 429, exponential backoff
  if (res.status === 429) {
    let delay = 1000;
    for (let attempt = 0; attempt < 5; attempt++) {
      const retryAfter = res.headers.get('retry-after');
      if (retryAfter) {
        const serverDelay = isNaN(+retryAfter)
          ? new Date(retryAfter).getTime() - Date.now()
          : +retryAfter * 1000;
        if (serverDelay > 0) delay = serverDelay;
      }
      await new Promise(r => setTimeout(r, delay));
      res = await doFetch(tokens.accessToken);
      if (res.status !== 429) break;
      delay = Math.min(delay * 2, 32000);
    }
  }

  return res;
}

// ─── Google Drive: PKCE helpers ────────────────────────────────────────

function generateCodeVerifier() {
  const array = new Uint8Array(64);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function generateCodeChallenge(verifier) {
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function exchangeCodeForTokens(code, codeVerifier, redirectUri) {
  const existingTokens = await getGDriveTokens();
  const tokenBody = new URLSearchParams({
    client_id: GDRIVE_CLIENT_ID,
    client_secret: GDRIVE_CLIENT_SECRET,
    code,
    code_verifier: codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody,
    credentials: 'omit'
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Token exchange failed (${tokenRes.status}): ${errText}`);
  }

  const tokenData = await tokenRes.json();
  const refreshToken = tokenData.refresh_token || (existingTokens && existingTokens.refreshToken) || null;
  if (!tokenData || !tokenData.access_token) {
    throw new Error('Token exchange failed: missing access token in response');
  }
  if (!refreshToken) {
    throw new Error(
      'Google OAuth did not return a refresh token. Check that you are using a Desktop app OAuth client and that the consent screen is not stuck in Testing.'
    );
  }
  const tokens = {
    accessToken: tokenData.access_token,
    refreshToken,
    expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000
  };
  await saveGDriveTokens(tokens);
  await browser.storage.local.set({ [SYNC_BACKEND_KEY]: 'gdrive' });
  cachedAppFolderId = null;
  await startSyncAlarm();
  affoDebugLog('[AFFO Background] Google Drive connected');
  return { ok: true };
}

function buildAuthUrl(codeChallenge, redirectUri, state, forceConsent) {
  const params = new URLSearchParams({
    client_id: GDRIVE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GDRIVE_SCOPE,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    state
  });
  if (forceConsent) params.set('prompt', 'consent');
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

// Tab-based auth for one loopback redirect URI:
// opens tab + intercepts redirect via webRequest (desktop + Android)
function startGDriveAuthViaTab(redirectUri, forceConsent) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    let oauthTabId = -1;
    let canCancelOAuthRedirect = false;
    let webRequestListenerRegistered = false;
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await generateCodeChallenge(codeVerifier);
    const state = generateCodeVerifier(); // random string for CSRF protection
    const authUrl = buildAuthUrl(codeChallenge, redirectUri, state, forceConsent);

    const cleanup = () => {
      if (webRequestListenerRegistered) {
        browser.webRequest.onBeforeRequest.removeListener(listener);
      }
      browser.tabs.onUpdated.removeListener(onTabUpdated);
    };

    const handleRedirectUrl = (redirectUrl, tabId) => {
      if (settled) return;
      // The filter pattern is broad (port stripped for Firefox compat),
      // so verify this is actually our redirect before acting
      if (!redirectUrl || !redirectUrl.startsWith(redirectUri)) return false;
      const url = new URL(redirectUrl);
      if (url.searchParams.get('state') !== state) return; // CSRF check
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');

      settled = true;
      cleanup();

      // Close the OAuth tab
      if (tabId >= 0) {
        browser.tabs.remove(tabId).catch(() => { });
      } else if (oauthTabId >= 0) {
        browser.tabs.remove(oauthTabId).catch(() => { });
      }

      if (error) {
        reject(new Error(`OAuth error: ${error}`));
      } else if (code) {
        exchangeCodeForTokens(code, codeVerifier, redirectUri)
          .then(resolve)
          .catch(reject);
      } else {
        reject(new Error('No authorization code received'));
      }

      return true;
    };

    const listener = (details) => {
      const handled = handleRedirectUrl(details.url, details.tabId);
      return handled && canCancelOAuthRedirect ? { cancel: true } : undefined;
    };

    const onTabUpdated = (tabId, changeInfo) => {
      if (settled) return;
      if (tabId !== oauthTabId) return;
      if (!changeInfo.url) return;
      if (handleRedirectUrl(changeInfo.url, tabId)) return;
      if (changeInfo.url.startsWith('https://accounts.google.com/info/unknownerror')) {
        settled = true;
        if (oauthTabId >= 0) {
          browser.tabs.remove(oauthTabId).catch(() => { });
        }
        cleanup();
        reject(new Error('Google OAuth returned unknownerror during account selection'));
      }
    };

    // Firefox match patterns don't support port numbers — strip port for the filter,
    // then do precise matching inside the listener via full URL comparison
    const filterPattern = redirectUri.replace(/:\d+/, '') + '*';
    const webRequestFilter = { urls: [filterPattern], types: ['main_frame', 'xmlhttprequest'] };
    try {
      browser.webRequest.onBeforeRequest.addListener(listener, webRequestFilter, ['blocking']);
      canCancelOAuthRedirect = true;
      webRequestListenerRegistered = true;
    } catch (e) {
      affoDebugWarn('[AFFO Background] Blocking OAuth redirect listener unavailable; observing redirect without cancellation:', e);
      browser.webRequest.onBeforeRequest.addListener(listener, webRequestFilter);
      webRequestListenerRegistered = true;
    }
    browser.tabs.onUpdated.addListener(onTabUpdated);

    try {
      const tab = await browser.tabs.create({ url: authUrl, active: true });
      oauthTabId = tab && typeof tab.id === 'number' ? tab.id : -1;
    } catch (e) {
      settled = true;
      cleanup();
      reject(e);
    }

    // Timeout after 5 minutes
    setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('OAuth flow timed out'));
      }
    }, 5 * 60 * 1000);
  });
}

async function startGDriveAuth() {
  // Always use tab-based OAuth with loopback redirect (native app flow).
  // Try localhost + 127.0.0.1 because some desktop Firefox account flows
  // fail with one host and succeed with the other.
  const existingTokens = await getGDriveTokens();
  const forceConsent = !(existingTokens && existingTokens.refreshToken);
  const errors = [];
  for (const redirectUri of GDRIVE_REDIRECT_URIS) {
    try {
      return await startGDriveAuthViaTab(redirectUri, forceConsent);
    } catch (e) {
      errors.push(`${redirectUri} -> ${e && e.message ? e.message : String(e)}`);
    }
  }
  throw new Error(`OAuth failed for all redirect hosts: ${errors.join(' | ')}`);
}

async function disconnectGDrive() {
  const tokens = await getGDriveTokens();
  const revokeToken = tokens && (tokens.refreshToken || tokens.accessToken);
  if (revokeToken) {
    // Best-effort revoke
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(revokeToken)}`, {
      method: 'POST',
      credentials: 'omit'
    }).catch(() => { });
  }
  await browser.storage.local.remove([GDRIVE_TOKENS_KEY, GDRIVE_AUTH_STATUS_KEY, SYNC_META_KEY, SYNC_BACKEND_KEY]);
  cachedAppFolderId = null;
  await stopSyncAlarm();
  affoDebugLog('[AFFO Background] Google Drive disconnected');
  return { ok: true };
}

// ─── Google Drive: Folder & File Operations ────────────────────────────

function buildSyncFolderName(suffix) {
  const trimmed = String(suffix || '').trim();
  return trimmed ? `${SYNC_FOLDER_NAME} ${trimmed}` : SYNC_FOLDER_NAME;
}

async function getAppFolderName() {
  const data = await browser.storage.local.get(GDRIVE_FOLDER_SUFFIX_KEY);
  const suffix = data[GDRIVE_FOLDER_SUFFIX_KEY];
  return buildSyncFolderName(suffix);
}

function resolveWebDavFolderName(data) {
  const suffix = data[WEBDAV_FOLDER_SUFFIX_KEY] !== undefined
    ? data[WEBDAV_FOLDER_SUFFIX_KEY]
    : data[GDRIVE_FOLDER_SUFFIX_KEY];
  return buildSyncFolderName(suffix);
}

async function getWebDavFolderName() {
  const data = await browser.storage.local.get([WEBDAV_FOLDER_SUFFIX_KEY, GDRIVE_FOLDER_SUFFIX_KEY]);
  return resolveWebDavFolderName(data);
}

async function findFolder(name, parentId) {
  const escapedName = escapeGDriveQueryLiteral(name);
  const escapedParentId = parentId ? escapeGDriveQueryLiteral(parentId) : null;
  const q = parentId
    ? `name='${escapedName}' and '${escapedParentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`
    : `name='${escapedName}' and 'root' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const res = await gdriveFetch(`${GDRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`);
  if (!res.ok) throw new Error(`Google Drive list failed: ${res.status}`);
  const data = await res.json();
  return data.files && data.files.length > 0 ? data.files[0].id : null;
}

async function createFolder(name, parentId) {
  const metadata = {
    name,
    mimeType: 'application/vnd.google-apps.folder'
  };
  if (parentId) metadata.parents = [parentId];
  const res = await gdriveFetch(`${GDRIVE_API}/files`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata)
  });
  if (!res.ok) throw new Error(`Google Drive folder creation failed: ${res.status}`);
  const data = await res.json();
  return data.id;
}

// ─── Google Drive: Sync I/O Layer ──────────────────────────────────────
// These four functions form the sync backend interface. runSync() calls
// only these (plus ensureAppFolder for init). To add WebDAV or another
// backend, implement the same interface:
//   init()                          → backend-specific setup (folder, auth)
//   get(name)                       → { data, remoteRev } | { notFound: true }
//   put(name, content, contentType) → { id, remoteRev }
//   remove(name)                    → void

async function ensureAppFolder() {
  if (cachedAppFolderId) {
    return { appFolderId: cachedAppFolderId };
  }

  const folderName = await getAppFolderName();

  // Find or create app folder
  let appFolderId = await findFolder(folderName, null);
  if (!appFolderId) {
    appFolderId = await createFolder(folderName, null);
    affoDebugLog(`[AFFO Background] Created Google Drive folder: ${folderName}`);
  }

  cachedAppFolderId = appFolderId;
  return { appFolderId };
}

async function findFilesByName(name, folderId) {
  const escapedName = escapeGDriveQueryLiteral(name);
  const escapedFolderId = escapeGDriveQueryLiteral(folderId);
  const q = `name='${escapedName}' and '${escapedFolderId}' in parents and trashed=false`;
  const res = await gdriveFetch(
    `${GDRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime,createdTime)&spaces=drive&orderBy=modifiedTime desc,createdTime desc&pageSize=100`
  );
  if (!res.ok) throw new Error(`Google Drive file search failed: ${res.status}`);
  const data = await res.json();
  return Array.isArray(data.files) ? data.files : [];
}

async function findFile(name, folderId) {
  const files = await findFilesByName(name, folderId);
  if (files.length > 1) {
    affoDebugWarn(`[AFFO Background] Duplicate Google Drive files found for ${name}; using latest modified file`);
  }
  return files.length > 0 ? files[0] : null;
}

async function gdriveGetFile(name, folderId) {
  const file = await findFile(name, folderId);
  if (!file) return { notFound: true };
  const res = await gdriveFetch(`${GDRIVE_API}/files/${file.id}?alt=media`);
  if (res.status === 404) return { notFound: true };
  if (!res.ok) throw new Error(`Google Drive GET failed: ${res.status}`);
  const text = await res.text();
  return { data: text, fileId: file.id, remoteRev: buildRemoteRevision(file) };
}

async function gdrivePutFile(name, folderId, content, contentType) {
  const matches = await findFilesByName(name, folderId);
  const existingId = matches.length > 0 ? matches[0].id : null;
  const boundary = '----AffoSyncBoundary' + Date.now();
  const metadata = existingId
    ? { name }
    : { name, parents: [folderId] };

  const body = [
    `--${boundary}\r\n`,
    'Content-Type: application/json; charset=UTF-8\r\n\r\n',
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\n`,
    `Content-Type: ${contentType}\r\n\r\n`,
    content,
    `\r\n--${boundary}--`
  ].join('');

  const url = existingId
    ? `${GDRIVE_UPLOAD_API}/files/${existingId}?uploadType=multipart&fields=id,modifiedTime`
    : `${GDRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,modifiedTime`;

  const res = await gdriveFetch(url, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body
  });

  if (!res.ok) throw new Error(`Google Drive upload failed: ${res.status}`);
  const data = await res.json();

  // Best-effort cleanup: keep one canonical file for a given name.
  for (let i = 1; i < matches.length; i++) {
    const dupId = matches[i] && matches[i].id;
    if (!dupId || dupId === data.id) continue;
    try {
      await gdriveFetch(`${GDRIVE_API}/files/${dupId}`, { method: 'DELETE' });
    } catch (e) {
      affoDebugWarn(`[AFFO Background] Failed deleting duplicate file ${name} (${dupId}):`, e);
    }
  }

  return {
    id: data.id,
    remoteRev: buildRemoteRevision(data)
  };
}

async function gdriveDeleteFile(name, folderId) {
  const matches = await findFilesByName(name, folderId);
  for (const match of matches) {
    const fileId = match && match.id;
    if (!fileId) continue;
    const res = await gdriveFetch(`${GDRIVE_API}/files/${fileId}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Google Drive delete failed: ${res.status}`);
    }
  }
}

// ─── WebDAV I/O ───────────────────────────────────────────────────────

async function getWebDavConfig() {
  const data = await browser.storage.local.get(WEBDAV_CONFIG_KEY);
  return data[WEBDAV_CONFIG_KEY] || null;
}

async function isWebDavConfigured() {
  const config = await getWebDavConfig();
  if (!config || !config.serverUrl) return false;
  if (config.anonymous) return true;
  return !!(config.username && config.password);
}

async function connectWebDav(config) {
  await browser.storage.local.set({
    [WEBDAV_CONFIG_KEY]: config,
    [SYNC_BACKEND_KEY]: 'webdav'
  });
  await startSyncAlarm();
  affoDebugLog('[AFFO Background] WebDAV connected');
  return { ok: true };
}

async function disconnectWebDav() {
  await browser.storage.local.remove([WEBDAV_CONFIG_KEY, SYNC_META_KEY, SYNC_BACKEND_KEY]);
  await stopSyncAlarm();
  affoDebugLog('[AFFO Background] WebDAV disconnected');
  return { ok: true };
}

async function testWebDavConnection(config) {
  let url = config.serverUrl.trim();
  if (!url.endsWith('/')) url += '/';
  const headers = webdavHeaders(config);
  // Try a simple PROPFIND on the root to verify connectivity + auth
  const res = await fetch(url, {
    method: 'PROPFIND',
    headers: { ...headers, Depth: '0' },
    credentials: 'omit'
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error('Authentication failed');
  }
  if (!res.ok && res.status !== 207) {
    throw new Error('WebDAV server returned: ' + res.status);
  }
  return { ok: true };
}

function webdavHeaders(config) {
  const headers = {};
  if (!config.anonymous && config.username && config.password) {
    headers['Authorization'] = 'Basic ' + btoa(config.username + ':' + config.password);
  }
  return headers;
}

function normalizeWebDavEtag(rawEtag) {
  if (typeof rawEtag !== 'string') return null;
  const etag = rawEtag.trim();
  if (!etag || /^W\//i.test(etag)) return null;
  // If-Match requires strong comparison. Only retain a quoted strong entity
  // tag; weak or malformed validators would make a compliant server return 412.
  return /^"[\x21\x23-\x7E\x80-\uFFFF]*"$/.test(etag) ? etag : null;
}

function buildWebDavRemoteRevision(etag) {
  const normalized = normalizeWebDavEtag(etag);
  return normalized ? `webdav-etag:${normalized}` : null;
}

function parseWebDavRemoteRevision(remoteRev) {
  const raw = (typeof remoteRev === 'string') ? remoteRev.trim() : '';
  if (!raw.startsWith('webdav-etag:')) return null;
  const etag = normalizeWebDavEtag(raw.slice('webdav-etag:'.length));
  return etag ? { etag } : null;
}

async function webdavInit() {
  const config = await getWebDavConfig();
  if (!config || !config.serverUrl) throw new Error('WebDAV not configured');
  let url = config.serverUrl.trim();
  if (!url.endsWith('/')) url += '/';
  const folderName = await getWebDavFolderName();
  url += encodeURIComponent(folderName) + '/';
  const headers = webdavHeaders(config);
  // Ensure folder exists (MKCOL; 405 = already exists on most servers)
  const mkcolRes = await fetch(url, {
    method: 'MKCOL', headers, credentials: 'omit'
  });
  if (!mkcolRes.ok && mkcolRes.status !== 405) {
    throw new Error('WebDAV MKCOL failed: ' + mkcolRes.status);
  }
  return { baseUrl: url, headers, username: config.anonymous ? '' : config.username };
}

// ─── Sync Backend Interface ───────────────────────────────────────────
// Each backend provides: init(), isConfigured(), get(name), put(name, content, contentType), remove(name)
// get returns { data, remoteRev } | { notFound: true }
// put returns { remoteRev } (if backend supports revision tracking)

const gdriveBackend = {
  name: 'gdrive',
  _folderId: null,
  async init() {
    const { appFolderId } = await ensureAppFolder();
    this._folderId = appFolderId;
  },
  async isConfigured() { return isGDriveConfigured(); },
  async get(name) { return gdriveGetFile(name, this._folderId); },
  async put(name, content, contentType) { return gdrivePutFile(name, this._folderId, content, contentType); },
  async remove(name) { return gdriveDeleteFile(name, this._folderId); },
};

const webdavBackend = {
  name: 'webdav',
  _baseUrl: null,
  _headers: {},
  async init() {
    const { baseUrl, headers, username } = await webdavInit();
    this._baseUrl = baseUrl;
    this._headers = headers;
    this._username = username;
  },
  async isConfigured() { return isWebDavConfigured(); },
  async get(name) {
    const res = await fetch(this._baseUrl + encodeURIComponent(name), {
      headers: this._headers,
      credentials: 'omit',
      cache: 'no-store'
    });
    if (res.status === 404) return { notFound: true };
    if (!res.ok) throw new Error(`WebDAV GET failed for ${name}: ${res.status}`);
    const data = await res.text();
    const remoteRev = buildWebDavRemoteRevision(res.headers.get('ETag'));
    return { data, remoteRev };
  },
  async put(name, content, contentType, options = {}) {
    const expected = parseWebDavRemoteRevision(options.expectedRemoteRev);
    const headers = { ...this._headers, 'Content-Type': contentType };
    if (expected && expected.etag) {
      headers['If-Match'] = expected.etag;
    } else if (options.expectMissing) {
      headers['If-None-Match'] = '*';
    }
    const res = await fetch(this._baseUrl + encodeURIComponent(name), {
      method: 'PUT',
      headers,
      body: content,
      credentials: 'omit'
    });
    if (res.status === 412) {
      const detail = expected
        ? 'WebDAV If-Match precondition failed'
        : 'WebDAV precondition failed without If-Match';
      throw syncRetryError(`Remote revision changed for ${name}; ${detail}`);
    }
    if (!res.ok) throw new Error(`WebDAV PUT failed for ${name}: ${res.status}`);
    let remoteRev = buildWebDavRemoteRevision(res.headers.get('ETag'));
    // Some DAV servers expose their usable ETag only on GET, not on the PUT
    // response. Confirm it without cache before giving up revision protection.
    if (!remoteRev) {
      let confirmed;
      try {
        confirmed = await this.get(name);
      } catch (e) {
        affoDebugWarn(`[AFFO Background] Could not confirm WebDAV revision for ${name}:`, e);
      }
      if (confirmed) {
        if (confirmed.notFound || await hashSyncContent(name, confirmed.data) !== await hashSyncContent(name, content)) {
          throw syncRetryError(`Remote revision changed for ${name} while confirming the upload`);
        }
        remoteRev = confirmed.remoteRev || null;
      }
    }
    return { remoteRev };
  },
  async remove(name) {
    const res = await fetch(this._baseUrl + encodeURIComponent(name), {
      method: 'DELETE', headers: this._headers, credentials: 'omit'
    });
    if (!res.ok && res.status !== 404) throw new Error('WebDAV DELETE failed: ' + res.status);
  },
};

async function getActiveBackend() {
  const data = await browser.storage.local.get(SYNC_BACKEND_KEY);
  const backend = data[SYNC_BACKEND_KEY];
  if (backend === 'webdav') return webdavBackend;
  if (backend === 'gdrive') return gdriveBackend;
  return null;
}

async function isSyncConfigured() {
  const backend = await getActiveBackend();
  return backend ? backend.isConfigured() : false;
}

async function setSyncBackendSelection(backendName) {
  const normalized = backendName === 'gdrive' || backendName === 'webdav' ? backendName : '';
  if (!normalized) {
    await browser.storage.local.remove(SYNC_BACKEND_KEY);
    await stopSyncAlarm();
    return { ok: true };
  }

  await browser.storage.local.set({ [SYNC_BACKEND_KEY]: normalized });
  if (await isSyncConfigured()) {
    await startSyncAlarm();
  } else {
    await stopSyncAlarm();
  }
  return { ok: true };
}

async function hasDataCollectionPermissionsApi() {
  if (!browser.permissions || typeof browser.permissions.getAll !== 'function') {
    return false;
  }
  try {
    const permissions = await browser.permissions.getAll();
    return !!(permissions && Object.prototype.hasOwnProperty.call(permissions, 'data_collection'));
  } catch (_) {
    return false;
  }
}

async function hasSyncDataCollectionConsent() {
  async function hasLegacySyncDataConsent() {
    try {
      const data = await browser.storage.local.get(SYNC_LEGACY_DATA_CONSENT_KEY);
      return data[SYNC_LEGACY_DATA_CONSENT_KEY] === true;
    } catch (e) {
      affoDebugWarn('[AFFO Background] Failed checking legacy sync consent:', e);
      return false;
    }
  }

  if (!browser.permissions || typeof browser.permissions.contains !== 'function') {
    return hasLegacySyncDataConsent();
  }
  const hasDataCollectionApi = await hasDataCollectionPermissionsApi();
  if (!hasDataCollectionApi) return hasLegacySyncDataConsent();
  try {
    return await browser.permissions.contains({
      data_collection: SYNC_OPTIONAL_DATA_COLLECTION
    });
  } catch (e) {
    affoDebugWarn('[AFFO Background] Failed checking sync data consent:', e);
    return false;
  }
}

async function assertSyncDataCollectionConsent() {
  const granted = await hasSyncDataCollectionConsent();
  if (!granted) {
    throw new Error('Sync consent was not granted');
  }
}

// ─── Sync Algorithm ───────────────────────────────────────────────────

function notifySyncFailure(errorMessage) {
  browser.runtime.sendMessage({
    type: 'affoSyncFailed',
    error: String(errorMessage || 'Unknown sync error')
  }).catch(() => { });
}

async function getLocalSyncMeta() {
  const data = await browser.storage.local.get(SYNC_META_KEY);
  const raw = data[SYNC_META_KEY];
  const meta = {
    lastSync: sanitizeTimestamp(raw && raw.lastSync),
    items: sanitizeSyncContainer(raw && raw.items)
  };
  if (raw?.favoritesBaseline) meta.favoritesBaseline = raw.favoritesBaseline;
  if (raw?.lastError) meta.lastError = raw.lastError;
  if (typeof raw?.remoteScope === 'string') meta.remoteScope = raw.remoteScope;
  return meta;
}

async function saveLocalSyncMeta(meta) {
  await browser.storage.local.set({
    [SYNC_META_KEY]: {
      ...(meta?.favoritesBaseline ? { favoritesBaseline: meta.favoritesBaseline } : {}),
      ...(meta?.lastError ? { lastError: meta.lastError } : {}),
      ...(meta?.remoteScope ? { remoteScope: meta.remoteScope } : {}),
      lastSync: sanitizeTimestamp(meta && meta.lastSync),
      items: sanitizeSyncContainer(meta && meta.items)
    }
  });
}

function sanitizeFavoriteConfigForSync(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) return null;
  const config = { ...rawConfig };
  if (Object.prototype.hasOwnProperty.call(config, 'fontFaceRule')) {
    delete config.fontFaceRule;
  }
  if (Object.prototype.hasOwnProperty.call(config, 'css2Url')) {
    delete config.css2Url;
  }
  if (Object.prototype.hasOwnProperty.call(config, '_css2Url')) {
    delete config._css2Url;
  }
  return config;
}

function sanitizeFavoritesForSync(rawFavorites, rawOrder) {
  const input = (rawFavorites && typeof rawFavorites === 'object' && !Array.isArray(rawFavorites)) ? rawFavorites : {};
  const favorites = {};
  Object.entries(input).forEach(([name, rawConfig]) => {
    const sanitized = sanitizeFavoriteConfigForSync(rawConfig);
    if (sanitized) favorites[name] = sanitized;
  });
  const orderBase = Array.isArray(rawOrder) ? rawOrder : Object.keys(favorites);
  const favoritesOrder = orderBase.filter(name => favorites[name] !== undefined);
  return { favorites, favoritesOrder };
}

// Push helper: normal sync checks remote revisions; one-shot push intentionally overwrites remote.
async function syncPush(backend, localState, filename, content, contentType, options = {}) {
  if (backend._syncScope && (await getLocalSyncMeta()).remoteScope !== backend._syncScope) {
    throw syncRetryError('Sync destination changed during sync');
  }
  const force = options.force === true;
  if (backend.name === 'gdrive') {
    if (force) {
      const putResult = await backend.put(filename, content, contentType);
      return putResult.remoteRev || null;
    }
    const expectedRemoteRev = getPushExpectedRemoteRevision(localState, options);
    const revCheck = await ensureRemoteRevisionUnchanged({ remoteRev: expectedRemoteRev }, filename, backend._folderId);
    assertRemoteRevisionUnchanged(revCheck, filename);
    const putResult = await backend.put(filename, content, contentType);
    return putResult.remoteRev || revCheck.currentRemoteRev || null;
  }
  const expectedRemoteRev = force ? null : getPushExpectedRemoteRevision(localState, options);
  const putResult = await backend.put(filename, content, contentType, {
    expectedRemoteRev, expectMissing: !force && options.expectMissing === true
  });
  return putResult.remoteRev || null;
}

function isRemoteRevisionConflict(error) {
  const message = String((error && error.message) || error || '');
  return /revision changed|precondition failed|\b412\b/i.test(message);
}

function canonicalSyncJson(data) {
  const sortKeys = (value) => {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
    }
    return value;
  };
  return JSON.stringify(sortKeys(data));
}

async function hashSyncContent(filename, content) {
  // JSON whitespace/property order do not change the synced value. Array order
  // and CSS text do, so preserve those when computing the local-only baseline.
  const text = filename.endsWith('.json') ? canonicalSyncJson(JSON.parse(content)) : content;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return 'sha256:' + Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function wholeFileConflict(filename, detail = 'Different local and remote changes') {
  return new Error(`${filename}: ${detail}. Both copies kept. Push once keeps this device’s settings. Pull once keeps the server’s settings. Both actions affect all synced settings.`);
}

// Only combine independent changes relative to the last acknowledged DAV copy.
// A missing key represents deletion, so edit/delete conflicts stay explicit.
function mergeFavoriteChanges(base, local, remote) {
  const equal = (a, b) => canonicalSyncJson(a) === canonicalSyncJson(b);
  const choose = (before, here, there, detail) => {
    if (equal(here, there) || equal(there, before)) return here;
    if (equal(here, before)) return there;
    throw wholeFileConflict(SYNC_FAVORITES_NAME, detail);
  };
  const maps = [base, local, remote].map(values => values[FAVORITES_KEY]);
  const names = new Set(maps.flatMap(map => Object.keys(map)));
  const favorites = {};
  for (const name of names) {
    const value = choose(...maps.map(map => Object.hasOwn(map, name) ? map[name] : undefined),
      `Conflicting edits to “${name}”`);
    if (value !== undefined) favorites[name] = value;
  }
  const tags = choose(...[base, local, remote].map(values => values[FAVORITE_TAGS_KEY]),
    'Conflicting changes to favorite tags');
  const metadata = tags ? { [FAVORITE_TAGS_KEY]: tags } : {};
  const orders = [base, local, remote].map(values =>
    values[FAVORITES_ORDER_KEY].filter(name => Object.hasOwn(favorites, name)));
  // New favorites are appended by the popup. Preserve a one-sided reorder,
  // keeping remote additions first when both devices appended favorites.
  if (equal(orders[1], orders[2]) || equal(orders[0], orders[2]) || equal(orders[0], orders[1])) {
    const order = equal(orders[0], orders[1]) ? orders[2] : orders[1];
    return { ...metadata, [FAVORITES_KEY]: favorites, [FAVORITES_ORDER_KEY]: order };
  }
  const existing = orders.map(order => order.filter(name => Object.hasOwn(maps[0], name)));
  const order = choose(...existing, 'Conflicting changes to favorite order');
  const combined = [...new Set([...order, ...orders[2], ...orders[1], ...Object.keys(favorites)])];
  for (const side of orders.slice(1)) {
    const additions = side.filter(name => !Object.hasOwn(maps[0], name));
    if (additions.length && !equal(side.slice(-additions.length), additions)) {
      throw wholeFileConflict(SYNC_FAVORITES_NAME, 'Conflicting changes to favorite order');
    }
  }
  return { ...metadata, [FAVORITES_KEY]: favorites, [FAVORITES_ORDER_KEY]: combined };
}

async function pushWholeSyncFile(backend, state, filename, content, contentType, force, recordBaseline) {
  if (backend.name !== 'webdav' || force) {
    return syncPush(backend, state, filename, content, contentType, { force });
  }
  state = { ...state, remoteRev: parseWebDavRemoteRevision(state.remoteRev) ? state.remoteRev : null };
  const desiredHash = await hashSyncContent(filename, content);
  const reconcile = async (latest, error) => {
    if (latest.notFound) {
      if (getExpectedRemoteRevision(state) || (state.remoteHash && state.remoteHash !== 'missing')) {
        throw new Error(`Missing WebDAV file ${filename}. Local changes kept.`);
      }
      return syncPush(backend, state, filename, content, contentType, { expectMissing: true });
    }
    const latestHash = await hashSyncContent(filename, latest.data);
    if (latestHash === desiredHash) return latest.remoteRev || null;
    if (latestHash !== state.remoteHash) {
      // A concurrent upload may have already published a newer manifest.
      // Only restart if it changes the direction of this sync.
      const manifest = await backend.get(SYNC_MANIFEST_NAME);
      if (!manifest.notFound && JSON.parse(manifest.data)?.items?.[filename]?.modified > state.modified) throw error;
      throw wholeFileConflict(filename);
    }
    // Re-upload only if the contents are still our acknowledged baseline, or
    // this is the first upload with no baseline. The fresh ETag guards this PUT.
    return syncPush(backend, state, filename, content, contentType, {
      expectedRemoteRev: latest.remoteRev || null
    });
  };
  if (!getExpectedRemoteRevision(state)) {
    const latest = await backend.get(filename);
    if (!state.remoteHash) {
      // Remember the snapshot used for this first write, including absence. If
      // conditional creation/update loses a race, retries must not treat the
      // competing contents as an unguarded first upload again.
      state.remoteHash = latest.notFound ? 'missing' : await hashSyncContent(filename, latest.data);
      state.remoteRev = latest.remoteRev || null;
      recordBaseline({ remoteHash: state.remoteHash, remoteRev: state.remoteRev });
    }
    return reconcile(latest, syncRetryError(`Remote revision changed for ${filename}; remote contents differ from the last sync`));
  }
  try {
    return await syncPush(backend, state, filename, content, contentType);
  } catch (error) {
    if (!isRemoteRevisionConflict(error)) throw error;
    return reconcile(await backend.get(filename), error);
  }
}

async function syncWholeFile(item, context) {
  const { backend, forcePush, forcePull, firstSync, now, localMeta, remoteManifest, recordLocalItem } = context;
  // Read values and their timestamp together: a separate metadata read could
  // attach a newer edit's timestamp to an older value captured before it.
  const localData = await browser.storage.local.get([...item.keys, SYNC_META_KEY]);
  const localState = sanitizeSyncItem(localData[SYNC_META_KEY]?.items?.[item.filename]);
  const localModified = localState.modified || 0;
  const remoteModified = remoteManifest.items[item.filename]?.modified || 0;
  const isDav = backend.name === 'webdav';
  const isDavFavorites = isDav && item.filename === SYNC_FAVORITES_NAME;
  if (isDavFavorites && !forcePull && !forcePush) {
    const base = localData[SYNC_META_KEY]?.favoritesBaseline;
    const encoded = await item.encode(localData);
    const local = item.decode(encoded);
    // Upgrade an existing installation only from a proven acknowledged copy.
    if (!base && remoteModified && localModified === remoteModified && localState.remoteHash
        && await hashSyncContent(item.filename, encoded) === localState.remoteHash) {
      recordLocalItem(item.filename, localModified, { ...localState, favoritesBaseline: local });
      return false;
    }
    if (base && canonicalSyncJson(local) !== canonicalSyncJson(base)) {
      const latest = await backend.get(item.filename);
      if (latest.notFound) throw new Error(`Missing WebDAV file ${item.filename}. Local changes kept.`);
      const remote = item.decode(latest.data);
      const merged = mergeFavoriteChanges(base, local, remote);
      await setStorageDuringSync(merged, localData, localMeta.remoteScope, false);
      // If the conditional PUT loses a race, the remote changes just applied
      // locally must not be mistaken for independent local edits on retry.
      recordLocalItem(item.filename, localModified, {
        remoteRev: latest.remoteRev, remoteHash: await hashSyncContent(item.filename, latest.data),
        favoritesBaseline: remote
      });
      const changed = canonicalSyncJson(merged) !== canonicalSyncJson(remote);
      const content = await item.encode(merged);
      const remoteRev = changed
        ? await syncPush(backend, localState, item.filename, content, 'application/json', {
          expectedRemoteRev: latest.remoteRev || null
        }) : latest.remoteRev;
      const modified = changed ? Math.max(localModified || now, remoteModified + 1) : remoteModified || localModified || now;
      const remoteHash = changed ? await hashSyncContent(item.filename, content) : localMeta.items[item.filename].remoteHash;
      recordLocalItem(item.filename, modified, { remoteRev, remoteHash, favoritesBaseline: merged });
      if (changed || !remoteModified) {
        setModified(remoteManifest.items, item.filename, modified, { remoteRev });
        return true;
      }
      return false;
    }
  }
  if (!forcePush && (forcePull || (firstSync && localModified === 0) || remoteModified > localModified)) {
    const file = await backend.get(item.filename);
    if (!file.notFound) {
      const values = item.decode(file.data);
      const remoteHash = await hashSyncContent(item.filename, file.data);
      // Whole-file values cannot be re-merged after an overlapping local edit.
      // In particular, a newer remote clock must not turn a retry into a pull
      // that overwrites the edit we just preserved.
      await setStorageDuringSync(values, localData, localMeta.remoteScope, false);
      const modified = remoteModified || now;
      recordLocalItem(item.filename, modified, { remoteRev: file.remoteRev, remoteHash, favoritesBaseline: values });
      if (firstSync) {
        setModified(remoteManifest.items, item.filename, modified, { remoteRev: file.remoteRev });
        return true;
      }
      return false;
    }
    if (remoteModified > 0) {
      throw syncRetryError(`Sync manifest lists ${item.filename}, but the file is missing. Local settings kept.`);
    }
    if (forcePull) {
      await setStorageDuringSync(item.empty, localData, localMeta.remoteScope, false);
      recordLocalItem(item.filename, 0, { remoteRev: null, remoteHash: 'missing' });
      return false;
    }
  }
  if (forcePush || (!forcePull && (firstSync || localModified > remoteModified))) {
    const content = await item.encode(localData);
    if (content == null) return false;
    const remoteHash = await hashSyncContent(item.filename, content);
    const favoritesBaseline = isDavFavorites ? item.decode(content) : undefined;
    if (forcePush && isDav && remoteModified) {
      const latest = await backend.get(item.filename);
      // Compare against the server, since another device may have edited it.
      // Explicit push must still be able to replace invalid JSON.
      if (!latest.notFound) {
        let latestHash;
        try {
          latestHash = await hashSyncContent(item.filename, latest.data);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
        if (latestHash === remoteHash) {
          recordLocalItem(item.filename, remoteModified, { remoteRev: latest.remoteRev, remoteHash, favoritesBaseline });
          return false;
        }
      }
    }
    const remoteRev = await pushWholeSyncFile(
      backend, localState, item.filename, content, item.contentType || 'application/json', forcePush,
      (baseline) => recordLocalItem(item.filename, localModified, baseline)
    );
    const modified = forcePush ? now : (localModified || now);
    setModified(remoteManifest.items, item.filename, modified, { remoteRev });
    recordLocalItem(item.filename, modified, { remoteRev, remoteHash, favoritesBaseline });
    return true;
  }
  return false;
}

function clearSyncRemoteState(meta) {
  delete meta.remoteScope;
  delete meta.favoritesBaseline;
  delete meta.lastError;
  meta.lastSync = 0;
  for (const item of Object.values(meta.items)) {
    delete item.remoteRev;
    delete item.remoteHash;
  }
}

// Folds the latest remote manifest into `remoteManifest` in place (newest entry
// per item wins) and returns its remote revision, so the next write targets it.
function foldRemoteManifest(remoteManifest, fetchResult) {
  if (!fetchResult || fetchResult.notFound) return null;
  let latestManifest = { version: 1, lastSync: 0, items: {} };
  try {
    const parsed = JSON.parse(fetchResult.data);
    latestManifest = {
      version: (parsed && parsed.version) ? parsed.version : 1,
      lastSync: sanitizeTimestamp(parsed && parsed.lastSync),
      items: sanitizeSyncContainer(parsed && parsed.items)
    };
  } catch (_) {
    affoDebugWarn('[AFFO Background] Concurrent manifest unparseable; overwriting');
  }
  const merged = mergeSyncMeta(latestManifest, remoteManifest);
  remoteManifest.items = merged.items;
  remoteManifest.lastSync = merged.lastSync;
  return fetchResult.remoteRev || null;
}

// Writes the sync manifest with optimistic concurrency. On a revision conflict
// (another device updated the manifest concurrently) it re-fetches, merges its
// per-item entries with the latest remote manifest (newest entry wins), and
// retries — so a concurrent device's manifest updates are not clobbered.
async function writeRemoteManifest(backend, remoteManifest, expectedRemoteRev, force) {
  let expected = expectedRemoteRev;
  let expectMissing = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    // Create case (no expected revision): a plain PUT would silently clobber a
    // manifest another device created since our initial GET. Recheck existence
    // and adopt its revision so the write goes through the optimistic path. This
    // narrows but does not fully close the window (no atomic create on Drive).
    if (!force && !expected) {
      const probe = await backend.get(SYNC_MANIFEST_NAME);
      expectMissing = probe.notFound === true;
      if (!probe.notFound) {
        expected = foldRemoteManifest(remoteManifest, probe);
      }
    }
    try {
      const payload = JSON.stringify(remoteManifest, null, 2);
      return await syncPush(
        backend,
        { remoteRev: expected },
        SYNC_MANIFEST_NAME,
        payload,
        'application/json',
        { force, expectMissing }
      );
    } catch (e) {
      if (force || attempt >= 2 || !isRemoteRevisionConflict(e)) throw e;
      const latest = await backend.get(SYNC_MANIFEST_NAME);
      expectMissing = latest.notFound === true;
      expected = latest.notFound ? null : foldRemoteManifest(remoteManifest, latest);
    }
  }
  throw new Error('Manifest write failed after repeated revision conflicts');
}

async function recordSyncFailure(message) {
  try {
    await queueSyncMetaMutation((meta) => {
      meta.lastError = { at: Date.now(), message: String(message).slice(0, 1500) };
    });
  } catch (error) {
    affoDebugWarn('[AFFO Background] Failed to save sync error', error);
  }
}

async function runSync(options = {}) {
  // Retry the entire merge with fresh metadata and contents. Retrying only the
  // failed PUT with a new ETag would overwrite changes we have never merged.
  for (let attempt = 0; attempt < 3; attempt++) {
    let result;
    try {
      result = await runSyncAttempt(options);
    } catch (error) {
      if (!error.syncRetry) {
        await recordSyncFailure(error.message || error);
        throw error;
      }
      result = { ok: false, error: error.message, retryable: true };
    }
    if (result.retryable && normalizeSyncMode(options.mode) === SYNC_MODE_MERGE && attempt < 2) continue;
    delete result.retryable;
    if (!result.ok) {
      await recordSyncFailure(result.error);
      notifySyncFailure(result.error);
    }
    return result;
  }
}

async function runSyncAttempt(options = {}) {
  const syncMode = normalizeSyncMode(options.mode);
  const forcePush = syncMode === SYNC_MODE_PUSH;
  const forcePull = syncMode === SYNC_MODE_PULL;

  if (!(await hasSyncDataCollectionConsent())) {
    affoDebugWarn('[AFFO Background] Sync skipped — optional data collection consent not granted');
    return { ok: true, skipped: true, reason: 'data_consent_not_granted' };
  }

  const backend = await getActiveBackend();
  if (!backend || !(await backend.isConfigured())) {
    affoDebugLog('[AFFO Background] Sync not configured — skipping sync');
    return { ok: true, skipped: true, reason: 'not_configured' };
  }

  const now = Date.now();
  await backend.init();
  backend._syncScope = backend.name === 'webdav'
    ? JSON.stringify(['webdav', backend._baseUrl, backend._username || ''])
    : JSON.stringify(['gdrive', backend._folderId]);
  await queueSyncMetaMutation((meta) => {
    if (meta.remoteScope && meta.remoteScope !== backend._syncScope) clearSyncRemoteState(meta);
    // Older installations have no scope. Reject revisions from the other
    // provider during migration rather than applying them to this destination.
    for (const item of Object.values(meta.items)) {
      if (item.remoteRev && item.remoteRev.startsWith('webdav-etag:') !== (backend.name === 'webdav')) {
        delete item.remoteRev;
        delete item.remoteHash;
      }
    }
    meta.remoteScope = backend._syncScope;
  });

  // Fetch remote manifest
  const manifestResult = await backend.get(SYNC_MANIFEST_NAME);
  let remoteManifest = { version: 1, lastSync: 0, items: {} };
  const firstSync = manifestResult.notFound;
  const manifestRemoteRev = firstSync ? null : (manifestResult.remoteRev || null);
  if (!firstSync) {
    try {
      const parsed = JSON.parse(manifestResult.data);
      remoteManifest = {
        version: parsed && parsed.version ? parsed.version : 1,
        lastSync: sanitizeTimestamp(parsed && parsed.lastSync),
        items: sanitizeSyncContainer(parsed && parsed.items)
      };
    } catch (e) {
      affoDebugWarn('[AFFO Background] Invalid sync manifest, starting fresh');
    }
  }

  const localMeta = await getLocalSyncMeta();
  if (localMeta.remoteScope !== backend._syncScope) throw syncRetryError('Sync destination changed during sync');
  const localMetaBeforeSync = {
    lastSync: localMeta.lastSync,
    items: sanitizeSyncContainer(localMeta.items)
  };
  let manifestChanged = false;
  const errors = [];
  const observedRemoteItems = new Set();
  const recordLocalItem = (filename, modified, options) => {
    if (filename === SYNC_FAVORITES_NAME) {
      localMeta.favoritesBaseline = backend.name === 'webdav' ? options.favoritesBaseline : undefined;
    }
    setModified(localMeta.items, filename, modified, options);
    observedRemoteItems.add(filename);
  };
  const wholeFileContext = { backend, forcePush, forcePull, firstSync, now, localMeta, remoteManifest, recordLocalItem };
  // ── Domain settings (per-domain merge via domains.json + domains-meta.json) ──
  try {
    const domainsItemKey = SYNC_DOMAINS_NAME;
    const domainsMetaItemKey = SYNC_DOMAINS_META_NAME;
    const localDomainsState = localMeta.items[domainsItemKey] || {};
    const localDomainsMetaState = localMeta.items[domainsMetaItemKey] || {};
    const localDomainsModified = sanitizeTimestamp(localDomainsState.modified);
    const remoteDomainsModified = sanitizeTimestamp(((remoteManifest.items || {})[domainsItemKey] || {}).modified);

    const [localDomainData, remoteDomainsResult, remoteDomainsMetaResult] = await Promise.all([
      browser.storage.local.get([APPLY_MAP_KEY, APPLY_MAP_META_KEY]),
      backend.get(SYNC_DOMAINS_NAME),
      backend.get(SYNC_DOMAINS_META_NAME)
    ]);

    const localApplyMap = sanitizeApplyMap(localDomainData[APPLY_MAP_KEY]);
    const localApplyMapMeta = sanitizeApplyMapMeta(localDomainData[APPLY_MAP_META_KEY]);

    const remoteApplyMap = (!remoteDomainsResult.notFound)
      ? sanitizeApplyMap(JSON.parse(remoteDomainsResult.data))
      : {};
    const remoteApplyMapMeta = (!remoteDomainsMetaResult.notFound)
      ? sanitizeApplyMapMeta(JSON.parse(remoteDomainsMetaResult.data))
      : { version: 1, byOrigin: {} };

    let mergedApplyMap;
    let mergedApplyMapMeta;
    let mergedModified;

    if (forcePush) {
      mergedApplyMap = localApplyMap;
      mergedApplyMapMeta = createForcedDomainMeta(
        Object.keys(localApplyMap),
        Object.keys(remoteApplyMap).filter((origin) => !Object.prototype.hasOwnProperty.call(localApplyMap, origin)),
        now, localApplyMapMeta, remoteApplyMapMeta,
        (origin) => jsonEqual(localApplyMap[origin], remoteApplyMap[origin])
      );
      mergedModified = getApplyMapMetaMaxModified(mergedApplyMapMeta.byOrigin);
    } else if (forcePull) {
      for (const origin of Object.keys(remoteApplyMap)) {
        if (!remoteApplyMapMeta.byOrigin[origin]) {
          remoteApplyMapMeta.byOrigin[origin] = { modified: remoteDomainsModified || now };
        }
      }
      mergedApplyMap = remoteApplyMap;
      mergedApplyMapMeta = remoteApplyMapMeta;
      mergedModified = getApplyMapMetaMaxModified(mergedApplyMapMeta.byOrigin) || remoteDomainsModified || now;
    } else {
      // Migration fallback: if per-origin metadata is absent, seed from whole-file timestamps.
      if (!Object.keys(localApplyMapMeta.byOrigin).length && localDomainsModified > 0) {
        for (const origin of Object.keys(localApplyMap)) {
          localApplyMapMeta.byOrigin[origin] = { modified: localDomainsModified };
        }
      }
      if (!Object.keys(remoteApplyMapMeta.byOrigin).length && remoteDomainsModified > 0) {
        for (const origin of Object.keys(remoteApplyMap)) {
          remoteApplyMapMeta.byOrigin[origin] = { modified: remoteDomainsModified };
        }
      }

      const allOrigins = new Set([
        ...Object.keys(localApplyMap),
        ...Object.keys(remoteApplyMap),
        ...Object.keys(localApplyMapMeta.byOrigin),
        ...Object.keys(remoteApplyMapMeta.byOrigin)
      ]);

      const mergedApplyMapByOriginMeta = {};
      mergedApplyMap = {};

      for (const origin of Array.from(allOrigins).sort()) {
        const localMetaItem = localApplyMapMeta.byOrigin[origin] || null;
        const remoteMetaItem = remoteApplyMapMeta.byOrigin[origin] || null;
        const cmp = compareSyncItems(localMetaItem, remoteMetaItem);
        const preferRemote = cmp < 0 || (cmp === 0 && (remoteMetaItem || remoteApplyMap[origin]));
        const winningMeta = sanitizeSyncItem(preferRemote ? remoteMetaItem : localMetaItem);
        const winningIsDeleted = sanitizeTimestamp(winningMeta.deletedAt) > 0;

        if (winningMeta.modified > 0) {
          if (winningIsDeleted) {
            mergedApplyMapByOriginMeta[origin] = {
              modified: winningMeta.modified,
              deletedAt: winningMeta.deletedAt
            };
            continue;
          }

          let winningConfig = preferRemote ? remoteApplyMap[origin] : localApplyMap[origin];
          if (!winningConfig || typeof winningConfig !== 'object' || Array.isArray(winningConfig)) {
            winningConfig = preferRemote ? localApplyMap[origin] : remoteApplyMap[origin];
          }
          if (winningConfig && typeof winningConfig === 'object' && !Array.isArray(winningConfig)) {
            mergedApplyMap[origin] = winningConfig;
            mergedApplyMapByOriginMeta[origin] = { modified: winningMeta.modified };
          }
          continue;
        }

        // Legacy fallback when both sides lack metadata.
        if (Object.prototype.hasOwnProperty.call(remoteApplyMap, origin)) {
          mergedApplyMap[origin] = remoteApplyMap[origin];
        } else if (Object.prototype.hasOwnProperty.call(localApplyMap, origin)) {
          mergedApplyMap[origin] = localApplyMap[origin];
        }
      }

      mergedApplyMapMeta = { version: 1, byOrigin: mergedApplyMapByOriginMeta };
      mergedModified = getApplyMapMetaMaxModified(mergedApplyMapByOriginMeta);
    }

    const localNeedsUpdate = !jsonEqual(localApplyMap, mergedApplyMap) || !jsonEqual(localApplyMapMeta, mergedApplyMapMeta);
    const remoteNeedsUpdate = !forcePull && (!jsonEqual(remoteApplyMap, mergedApplyMap) || !jsonEqual(remoteApplyMapMeta, mergedApplyMapMeta));

    if (localNeedsUpdate) {
      await setStorageDuringSync({
        [APPLY_MAP_KEY]: mergedApplyMap,
        [APPLY_MAP_META_KEY]: mergedApplyMapMeta
      }, localDomainData, localMeta.remoteScope);
    }

    let domainsRemoteRev = remoteDomainsResult.notFound ? null : (remoteDomainsResult.remoteRev || null);
    let domainsMetaRemoteRev = remoteDomainsMetaResult.notFound ? null : (remoteDomainsMetaResult.remoteRev || null);

    if (remoteNeedsUpdate) {
      domainsRemoteRev = await syncPush(
        backend,
        localDomainsState,
        SYNC_DOMAINS_NAME,
        JSON.stringify(mergedApplyMap, null, 2),
        'application/json',
        { force: forcePush, expectedRemoteRev: domainsRemoteRev, expectMissing: remoteDomainsResult.notFound }
      );
      domainsMetaRemoteRev = await syncPush(
        backend,
        localDomainsMetaState,
        SYNC_DOMAINS_META_NAME,
        JSON.stringify(mergedApplyMapMeta, null, 2),
        'application/json',
        { force: forcePush, expectedRemoteRev: domainsMetaRemoteRev, expectMissing: remoteDomainsMetaResult.notFound }
      );
      manifestChanged = true;
    }

    if (mergedModified > 0 || domainsRemoteRev || domainsMetaRemoteRev) {
      if (mergedModified > 0) {
        recordLocalItem(domainsItemKey, mergedModified, { remoteRev: domainsRemoteRev });
        recordLocalItem(domainsMetaItemKey, mergedModified, { remoteRev: domainsMetaRemoteRev });
      } else {
        recordLocalItem(domainsItemKey, localDomainsModified || now, { remoteRev: domainsRemoteRev });
        recordLocalItem(domainsMetaItemKey, localDomainsModified || now, { remoteRev: domainsMetaRemoteRev });
      }
      if (remoteNeedsUpdate || mergedModified > 0) {
        const manifestModified = mergedModified || now;
        setModified(remoteManifest.items, domainsItemKey, manifestModified, { remoteRev: domainsRemoteRev });
        setModified(remoteManifest.items, domainsMetaItemKey, manifestModified, { remoteRev: domainsMetaRemoteRev });
      }
    }
  } catch (e) {
    affoDebugWarn('[AFFO Background] Domain settings sync error:', e);
    errors.push(e);
  }

  // Whole-file settings share snapshot guards and revision recovery so every
  // incoming value is checked against the local values read before networking.
  const rouletteKeys = [SUBSTACK_ROULETTE_KEY, SUBSTACK_ROULETTE_SERIF_KEY, SUBSTACK_ROULETTE_SANS_KEY, SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY, SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY];
  const rouletteValues = (stored) => ({
    [SUBSTACK_ROULETTE_KEY]: stored[SUBSTACK_ROULETTE_KEY] !== false,
    [SUBSTACK_ROULETTE_SERIF_KEY]: Array.isArray(stored[SUBSTACK_ROULETTE_SERIF_KEY]) ? stored[SUBSTACK_ROULETTE_SERIF_KEY] : [],
    [SUBSTACK_ROULETTE_SANS_KEY]: Array.isArray(stored[SUBSTACK_ROULETTE_SANS_KEY]) ? stored[SUBSTACK_ROULETTE_SANS_KEY] : [],
    [SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY]: stored[SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY] !== false,
    [SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY]: Array.isArray(stored[SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY]) ? stored[SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY] : [
      { source: 'Spectral', target: 'Sroulette Serif' },
      { source: 'Roboto Slab', target: 'Sroulette Serif' },
      { source: 'SF Pro Display', target: 'Sroulette Sans' }
    ]
  });
  const favoriteValues = (stored) => {
    const { favorites, favoritesOrder } = sanitizeFavoritesForSync(stored[FAVORITES_KEY], stored[FAVORITES_ORDER_KEY]);
    const values = { [FAVORITES_KEY]: favorites, [FAVORITES_ORDER_KEY]: favoritesOrder };
    const tags = stored[FAVORITE_TAGS_KEY];
    if (Array.isArray(tags?.quickPick)) {
      const valid = list => [...new Set(list.filter(name => typeof name === 'string' && Object.hasOwn(favorites, name)))];
      values[FAVORITE_TAGS_KEY] = {
        quickPick: valid(tags.quickPick),
        custom: Object.fromEntries(Object.entries(tags.custom || {}).filter(([, names]) => Array.isArray(names))
          .map(([tag, names]) => [tag, valid(names)]))
      };
    }
    return values;
  };
  const wholeFileItems = [
    {
      filename: SYNC_FAVORITES_NAME,
      keys: [FAVORITES_KEY, FAVORITES_ORDER_KEY, FAVORITE_TAGS_KEY],
      encode: (stored) => JSON.stringify(favoriteValues(stored), null, 2),
      decode: (text) => {
        const data = JSON.parse(text);
        const favorites = data?.[FAVORITES_KEY];
        if (!favorites || typeof favorites !== 'object' || Array.isArray(favorites)) {
          throw new Error('Invalid favorites.json. Expected a favorites map.');
        }
        return favoriteValues(data);
      },
      empty: favoriteValues({})
    },
    {
      filename: SYNC_CUSTOM_FONTS_NAME,
      keys: [CUSTOM_FONTS_CSS_KEY],
      contentType: 'text/css',
      async encode(stored) {
        const css = stored[CUSTOM_FONTS_CSS_KEY];
        if (css != null) return css;
        const response = await fetch(browser.runtime.getURL('custom-fonts-starter.css'));
        return await response.text() || null;
      },
      decode: (text) => ({ [CUSTOM_FONTS_CSS_KEY]: text }),
      empty: { [CUSTOM_FONTS_CSS_KEY]: '' }
    },
    ...[
      [KNOWN_SERIF_KEY, SYNC_KNOWN_SERIF_NAME],
      [KNOWN_SANS_KEY, SYNC_KNOWN_SANS_NAME],
      [DETECTION_SKIP_KEY, SYNC_DETECTION_SKIP_NAME],
      [PRESERVED_FONTS_KEY, SYNC_PRESERVED_FONTS_NAME],
      [CUSTOM_FONT_AXES_KEY, SYNC_CUSTOM_FONT_AXES_NAME]
    ].map(([key, filename]) => {
      const isObject = key === CUSTOM_FONT_AXES_KEY;
      return {
        filename,
        keys: [key],
        encode: (stored) => (isObject
          ? stored[key] && typeof stored[key] === 'object' && !Array.isArray(stored[key])
          : Array.isArray(stored[key])) ? JSON.stringify(stored[key], null, 2) : null,
        decode: (text) => ({ [key]: JSON.parse(text) }),
        empty: { [key]: isObject ? {} : [] }
      };
    }),
    {
      filename: SYNC_SUBSTACK_ROULETTE_NAME,
      keys: rouletteKeys,
      encode: (stored) => JSON.stringify(rouletteValues(stored), null, 2),
      decode: (text) => rouletteValues(JSON.parse(text)),
      empty: rouletteValues({})
    }
  ];
  for (const item of wholeFileItems) {
    try {
      manifestChanged = await syncWholeFile(item, wholeFileContext) || manifestChanged;
    } catch (error) {
      affoDebugWarn(`[AFFO Background] ${item.filename} sync error:`, error);
      errors.push(error);
    }
  }

  // ── Per-origin domain array settings ──
  const domainArrayItems = [
    {
      key: INLINE_DOMAINS_KEY,
      localMetaStorageKey: INLINE_DOMAINS_META_KEY,
      filename: SYNC_INLINE_DOMAINS_NAME,
      metaFilename: SYNC_INLINE_DOMAINS_META_NAME,
      label: 'Inline apply domains',
      defaultOrigins: []
    },
    {
      key: APPLY_AFTER_PARSING_DOMAINS_KEY,
      localMetaStorageKey: APPLY_AFTER_PARSING_DOMAINS_META_KEY,
      filename: SYNC_APPLY_AFTER_PARSING_DOMAINS_NAME,
      metaFilename: SYNC_APPLY_AFTER_PARSING_DOMAINS_META_NAME,
      label: 'Apply After Parsing domains',
      defaultOrigins: DEFAULT_APPLY_AFTER_PARSING_DOMAINS
    },
    {
      key: WAITFORIT_DOMAINS_KEY,
      localMetaStorageKey: WAITFORIT_DOMAINS_META_KEY,
      filename: SYNC_WAITFORIT_DOMAINS_NAME,
      metaFilename: SYNC_WAITFORIT_DOMAINS_META_NAME,
      label: 'Wait For It domains'
    },
    {
      key: IGNORE_COMMENTS_DOMAINS_KEY,
      localMetaStorageKey: IGNORE_COMMENTS_DOMAINS_META_KEY,
      filename: SYNC_IGNORE_COMMENTS_DOMAINS_NAME,
      metaFilename: SYNC_IGNORE_COMMENTS_DOMAINS_META_NAME,
      label: 'Ignore comments domains'
    },
    {
      key: BLOCK_JAVASCRIPT_DOMAINS_KEY,
      localMetaStorageKey: BLOCK_JAVASCRIPT_DOMAINS_META_KEY,
      filename: SYNC_BLOCK_JAVASCRIPT_DOMAINS_NAME,
      metaFilename: SYNC_BLOCK_JAVASCRIPT_DOMAINS_META_NAME,
      label: 'Block JavaScript domains',
      defaultOrigins: AFFOBlockJavascriptUtils.DEFAULT_DOMAINS
    },
    {
      key: SUBSTACK_BEIGE_DISABLED_DOMAINS_KEY,
      localMetaStorageKey: SUBSTACK_BEIGE_DISABLED_DOMAINS_META_KEY,
      filename: SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_NAME,
      metaFilename: SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_META_NAME,
      label: 'Substack Roulette beige disabled domains'
    }
  ];
  for (const item of domainArrayItems) {
    try {
      const localArrayState = localMeta.items[item.filename] || {};
      const localMetaState = localMeta.items[item.metaFilename] || {};
      const localArrayModified = sanitizeTimestamp(localArrayState.modified);
      const remoteArrayModified = sanitizeTimestamp(((remoteManifest.items || {})[item.filename] || {}).modified);

      const [localData, remoteArrayResult, remoteMetaResult] = await Promise.all([
        browser.storage.local.get([item.key, item.localMetaStorageKey]),
        backend.get(item.filename),
        backend.get(item.metaFilename)
      ]);

      const localOrigins = sanitizeDomainOriginArray(
        Array.isArray(localData[item.key]) ? localData[item.key] : item.defaultOrigins
      );
      const remoteOrigins = (!remoteArrayResult.notFound)
        ? sanitizeDomainOriginArray(JSON.parse(remoteArrayResult.data))
        : [];
      const localOriginMeta = sanitizeDomainOriginMeta(localData[item.localMetaStorageKey]);
      const remoteOriginMeta = (!remoteMetaResult.notFound)
        ? sanitizeDomainOriginMeta(JSON.parse(remoteMetaResult.data))
        : { version: 1, byOrigin: {} };

      let mergedMeta;
      let mergedOrigins;
      let mergedModified;
      if (forcePush) {
        mergedOrigins = localOrigins;
        mergedMeta = createForcedDomainMeta(
          localOrigins,
          remoteOrigins.filter((origin) => !localOrigins.includes(origin)),
          now, localOriginMeta, remoteOriginMeta, (origin) => remoteOrigins.includes(origin)
        );
        mergedModified = getApplyMapMetaMaxModified(mergedMeta.byOrigin);
      } else if (forcePull) {
        seedDomainMetaFromArray(remoteOriginMeta, remoteOrigins, remoteArrayModified, now);
        mergedOrigins = remoteOrigins;
        mergedMeta = remoteOriginMeta;
        mergedModified = getApplyMapMetaMaxModified(mergedMeta.byOrigin) || remoteArrayModified || now;
      } else {
        seedDomainMetaFromArray(localOriginMeta, localOrigins, localArrayModified, now);
        seedDomainMetaFromArray(remoteOriginMeta, remoteOrigins, remoteArrayModified, now);
        const merged = mergeDomainOriginMeta(localOriginMeta, remoteOriginMeta);
        mergedMeta = merged.mergedMeta;
        mergedOrigins = merged.mergedOrigins;
        mergedModified = getApplyMapMetaMaxModified(mergedMeta.byOrigin);
      }
      const remoteMetaAsOrigins = Object.keys(remoteOriginMeta.byOrigin)
        .filter((origin) => !sanitizeTimestamp(remoteOriginMeta.byOrigin[origin].deletedAt))
        .sort();
      const localNeedsUpdate = !jsonEqual(localOrigins, mergedOrigins) || !jsonEqual(localOriginMeta, mergedMeta);
      const remoteNeedsUpdate = !forcePull && (!jsonEqual(remoteOrigins, mergedOrigins)
        || !jsonEqual(remoteOriginMeta, mergedMeta)
        || !jsonEqual(remoteMetaAsOrigins, mergedOrigins));

      if (localNeedsUpdate) {
        await setStorageDuringSync({
          [item.key]: mergedOrigins,
          [item.localMetaStorageKey]: mergedMeta
        }, localData, localMeta.remoteScope);
      }

      let arrayRemoteRev = remoteArrayResult.notFound ? null : (remoteArrayResult.remoteRev || null);
      let metaRemoteRev = remoteMetaResult.notFound ? null : (remoteMetaResult.remoteRev || null);
      if (remoteNeedsUpdate) {
        arrayRemoteRev = await syncPush(
          backend,
          localArrayState,
          item.filename,
          JSON.stringify(mergedOrigins, null, 2),
          'application/json',
          { force: forcePush, expectedRemoteRev: arrayRemoteRev, expectMissing: remoteArrayResult.notFound }
        );
        metaRemoteRev = await syncPush(
          backend,
          localMetaState,
          item.metaFilename,
          JSON.stringify(mergedMeta, null, 2),
          'application/json',
          { force: forcePush, expectedRemoteRev: metaRemoteRev, expectMissing: remoteMetaResult.notFound }
        );
        manifestChanged = true;
      }

      if (mergedModified > 0 || arrayRemoteRev || metaRemoteRev) {
        recordLocalItem(item.filename, mergedModified || localArrayModified || now, { remoteRev: arrayRemoteRev });
        recordLocalItem(item.metaFilename, mergedModified || localArrayModified || now, { remoteRev: metaRemoteRev });
        if (remoteNeedsUpdate || mergedModified > 0) {
          const manifestModified = mergedModified || now;
          setModified(remoteManifest.items, item.filename, manifestModified, { remoteRev: arrayRemoteRev });
          setModified(remoteManifest.items, item.metaFilename, manifestModified, { remoteRev: metaRemoteRev });
        }
      }
    } catch (e) {
      affoDebugWarn(`[AFFO Background] ${item.label} sync error:`, e);
      errors.push(e);
    }
  }

  // ── Update manifests ──
  if (manifestChanged || firstSync) {
    remoteManifest.lastSync = now;
    try {
      // Force on explicit push/pull (user chose to overwrite); optimistic + merge-retry otherwise.
      await writeRemoteManifest(backend, remoteManifest, manifestRemoteRev, forcePush || forcePull);
    } catch (e) {
      affoDebugWarn('[AFFO Background] Manifest write error:', e);
      errors.push(e);
    }
  }

  if (errors.length === 0) {
    localMeta.lastSync = now;
  }
  try {
    await mergeAndSaveLocalSyncMeta(localMeta, {
      overwriteBaselineItems: forcePull || forcePush ? localMetaBeforeSync.items
        : localMeta.favoritesBaseline && observedRemoteItems.has(SYNC_FAVORITES_NAME)
          ? { [SYNC_FAVORITES_NAME]: localMetaBeforeSync.items[SYNC_FAVORITES_NAME] }
          : null,
      observedRemoteItems
    });
  } catch (error) {
    errors.push(error);
  }

  if (errors.length > 0) {
    const msg = errors.map(e => e && e.message ? e.message : String(e)).join('; ');
    affoDebugWarn(`[AFFO Background] Sync completed with ${errors.length} error(s): ${msg}`);
    return {
      ok: false, error: msg, partialErrors: errors.length,
      retryable: errors.every((error) => error.syncRetry || isRemoteRevisionConflict(error))
    };
  }

  affoDebugLog('[AFFO Background] Sync completed successfully');
  return { ok: true };
}

function scheduleAutoSync() {
  enqueueSync({ notifyOnError: true }).catch(() => { });
}

function enqueueSync(options = {}) {
  const notifyOnError = options.notifyOnError !== false;
  const queued = syncQueue
    .catch(() => undefined)
    .then(async () => {
      if (!(await isSyncConfigured())) {
        return { ok: true, skipped: true, reason: 'not_configured' };
      }
      return runSync({ mode: options.mode });
    });

  syncQueue = queued.then(
    () => undefined,
    (e) => {
      if (notifyOnError) {
        affoDebugWarn('[AFFO Background] Auto-sync queue error:', e);
        notifySyncFailure(e && e.message ? e.message : String(e));
      }
      return undefined;
    }
  );

  return queued;
}

// Update local sync timestamp when data changes
async function markLocalItemModified(itemKey) {
  await queueSyncMetaMutation((meta) => {
    setModified(meta.items, itemKey, Math.max(Date.now(), (meta.items[itemKey]?.modified || 0) + 1));
  });
}


// ─── Periodic Sync Alarm ────────────────────────────────────────────────

function hasAlarmsApi() {
  return !!(
    browser &&
    browser.alarms &&
    typeof browser.alarms.create === 'function' &&
    typeof browser.alarms.clear === 'function' &&
    browser.alarms.onAlarm &&
    typeof browser.alarms.onAlarm.addListener === 'function'
  );
}

async function startSyncAlarm() {
  if (!hasAlarmsApi()) {
    affoDebugWarn('[AFFO Background] browser.alarms API unavailable; periodic sync disabled');
    return { ok: true, skipped: true, reason: 'alarms_unavailable' };
  }
  await browser.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: SYNC_ALARM_PERIOD_MINUTES });
  affoDebugLog(`[AFFO Background] Periodic sync alarm started (every ${SYNC_ALARM_PERIOD_MINUTES}m)`);
  return { ok: true };
}

async function stopSyncAlarm() {
  if (!hasAlarmsApi()) {
    return { ok: true, skipped: true, reason: 'alarms_unavailable' };
  }
  await browser.alarms.clear(SYNC_ALARM_NAME);
  affoDebugLog('[AFFO Background] Periodic sync alarm stopped');
  return { ok: true };
}

if (hasAlarmsApi()) {
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SYNC_ALARM_NAME) {
      affoDebugLog('[AFFO Background] Periodic sync alarm fired');
      scheduleAutoSync();
    }
  });
}

// Sync when device comes back online (covers wake-from-sleep scenarios)
if (typeof self !== 'undefined' && self.addEventListener) {
  self.addEventListener('online', () => {
    affoDebugLog('[AFFO Background] Network restored — triggering sync');
    isSyncConfigured().then(configured => {
      if (configured) scheduleAutoSync();
    });
  });
}

// On background script wake, ensure alarm is running if sync is configured
isSyncConfigured().then(configured => {
  if (configured) startSyncAlarm();
});

AFFOBackgroundFontRuntime.startup();

function appendUniquePageFontRules(target, rules) {
  (Array.isArray(rules) ? rules : []).forEach(rule => {
    const text = String(rule || '').trim();
    if (text && !target.includes(text)) target.push(text);
  });
}

function arrayBufferToPageFontDataUrl(buffer, fontUrl) {
  const bytes = new Uint8Array(buffer);
  const parts = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize)));
  }
  const binaryFormat = AFFOPageFontUtils.detectFontBinaryFormat(buffer);
  const format = binaryFormat || AFFOPageFontUtils.getFontFormat(fontUrl);
  const mimeType = AFFOPageFontUtils.getFontMimeType(format);
  return `data:${mimeType};base64,${btoa(parts.join(''))}`;
}

// Each job reads one binary at a time. Share both slots across all popups,
// Settings scans, WhatFont cards and page-font imports.
const inspectionQueue = [];
let runningInspections = 0;
function pumpInspections() {
  while (runningInspections < 2 && inspectionQueue.length) {
    const job = inspectionQueue.shift();
    job.signal?.removeEventListener('abort', job.cancel);
    runningInspections++;
    Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
      runningInspections--;
      pumpInspections();
    });
  }
}

function scheduleInspection(run, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const job = { run, signal, resolve, reject };
    job.cancel = () => {
      inspectionQueue.splice(inspectionQueue.indexOf(job), 1);
      reject(signal.reason);
    };
    signal?.addEventListener('abort', job.cancel, { once: true });
    inspectionQueue.push(job);
    pumpInspections();
  });
}

// Firefox's background document can create a dedicated worker. The
// Chromium MV3 service worker has no Worker constructor. Keep that path
// inline, with the same decoder, validation, pacing and cancellation.
function createScanParser(signal) {
  if (typeof globalThis.Worker !== 'function') return null;
  let worker;
  let rejectCurrent;
  function close() {
    worker?.terminate();
    worker = null;
    rejectCurrent?.(signal.reason);
    signal.removeEventListener('abort', close);
  }
  signal.addEventListener('abort', close, { once: true });
  async function parse(data, owned) {
    signal.throwIfAborted();
    worker ||= new globalThis.Worker(browser.runtime.getURL('font-inspection-worker.js'));
    try {
      return await new Promise((resolve, reject) => {
        rejectCurrent = reject;
        worker.onmessage = event => resolve(AFFOPageFontUtils.fromWorkerResult(event.data));
        worker.onerror = worker.onmessageerror = () => {
          worker.terminate();
          worker = null;
          reject(new Error('Font worker failed'));
        };
        // Only a freshly decoded embedded buffer belongs to this scan.
        // Remote buffers can still be queued for cache writes or in use by a tab.
        worker.postMessage(data, owned ? [data] : []);
      });
    } finally {
      rejectCurrent = null;
      if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }
  }
  return { parse, close };
}

// Cache only raw binary metadata. Aliases can have different CSS ranges,
// style descriptors and manual settings even when they share a file.
const binaryAxes = new Map();
const MAX_BINARY_AXIS_ENTRIES = 128;
async function inspectBinary(data, signal, parser, owned = false) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  signal?.throwIfAborted();
  const key = String.fromCharCode(...digest);
  let pending = binaryAxes.get(key);
  if (pending) {
    binaryAxes.delete(key);
  } else {
    // A cancellable worker owns its in-flight parse. Share only its
    // completed result so stopping this scan cannot abort another consumer.
    pending = parser ? Promise.resolve(await parser.parse(data, owned))
      : AFFOPageFontUtils.buildFontBinaryAxisDefinition(data);
    if (binaryAxes.size >= MAX_BINARY_AXIS_ENTRIES) binaryAxes.delete(binaryAxes.keys().next().value);
  }
  binaryAxes.set(key, pending);
  let definition;
  try {
    definition = await pending;
    return definition;
  } finally {
    if (!AFFOPageFontUtils.hasVerifiedAxes(definition) && binaryAxes.get(key) === pending) binaryAxes.delete(key);
  }
}

// Share the budget across families so single-face families also yield. Slow network
// reads already give the event loop time to run.
let scanBytes = 0;
let scanWork = 0;
let lastScanEnd = 0;
function scanPauseMs(start, end, bytes) {
  if (start - lastScanEnd > 50) scanBytes = scanWork = 0;
  lastScanEnd = end;
  scanBytes += bytes;
  scanWork += end - start;
  // Yield after a MiB or a frame of work. Allow 4 ms per MiB or
  // one quarter of the work time, capped even for a single large file.
  if (scanBytes < 1024 * 1024 && scanWork < 16) return 0;
  const delay = Math.min(24, Math.ceil(Math.max(scanBytes / (256 * 1024), scanWork / 4)));
  scanBytes = scanWork = 0;
  return delay;
}

async function readFamilyAxes(css, google = false, signal, onProgress, parser) {
  const rules = AFFOPageFontUtils.extractFontFaceBlocks(css);
  const preferred = AFFOPageFontUtils.selectBestFontFaceRule(rules, 400, 'normal');
  if (preferred) rules.unshift(...rules.splice(rules.indexOf(preferred), 1));
  // For Google CSS, use one representative subset per style. Custom CSS
  // can point each subset at a distinct design, so inspect every rule.
  const styles = new Set();
  const selected = rules.filter(rule => {
    if (!google) return true;
    const style = /font-style:\s*italic/i.test(rule) ? 'italic' : 'normal';
    if (styles.has(style)) return false;
    styles.add(style);
    return true;
  });
  const results = [];
  const sources = new Map();
  let complete = true;
  let lastYield = performance.now();
  for (const rule of selected) {
    // Decoding embedded faces may only schedule microtasks. Let Firefox
    // deliver disconnects and progress updates between files in a large family.
    if (signal && performance.now() - lastYield >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
    signal?.throwIfAborted();
    const urls = google ? AFFOPageFontUtils.extractRemoteFontUrls(rule) : AFFOPageFontUtils.inspectionSources(rule);
    const key = urls.join('\n');
    if (!sources.has(key)) {
      const source = await readFontSource(rule, false, signal, urls, parser);
      sources.set(key, source);
      if (urls.length && onProgress) {
        signal?.throwIfAborted();
        onProgress(source.failures);
        if (source.started != null) {
          const delay = scanPauseMs(source.started, performance.now(), source.bytes);
          if (delay) {
            await new Promise(resolve => setTimeout(resolve, delay));
            signal?.throwIfAborted();
            lastYield = performance.now();
          }
        }
      }
    }
    const { fontDefinition } = sources.get(key);
    if (urls.length && !AFFOPageFontUtils.hasVerifiedAxes(fontDefinition)) complete = false;
    const face = AFFOPageFontUtils.mergeAxisDefinitions(
      fontDefinition, AFFOPageFontUtils.buildFontFaceAxisDefinition(rule)
    );
    if (face.instances && /font-style:\s*italic/i.test(rule)) {
      face.instances = face.instances.map(item => ({ ...item, fontStyle: 'italic' }));
    }
    results.push(face);
  }
  return { metadata: AFFOPageFontUtils.combineFaces(results), complete };
}

async function readFontSource(rule, embed, signal, sources, parser) {
  signal?.throwIfAborted();
  const urls = sources || AFFOPageFontUtils.extractRemoteFontUrls(rule);
  // A later src alternative can satisfy the face. Return diagnostics only
  // when every supported source failed, never including embedded data.
  const failures = [];
  for (const url of urls) {
    const embedded = /^data:/i.test(url);
    const fail = reason => {
      if (!sources) return;
      const failure = { reason };
      if (!embedded) {
        try {
          const remote = new URL(url);
          remote.username = remote.password = '';
          failure.url = remote.href;
        } catch (_) { failure.reason = 'Invalid URL'; }
      } else failure.embedded = true;
      failures.push(failure);
    };
    try {
      // Embedded custom sources never enter the network or the URL cache.
      if (embedded) {
        const started = performance.now();
        const { data, fontDefinition: staticFace } = AFFOPageFontUtils.inspectEmbeddedFont(
          url.slice(url.indexOf(',') + 1), AFFOMessaging.decodeBinaryResponseData
        );
        if (staticFace) return { fontDefinition: staticFace, started, bytes: 0 };
        const bytes = data.byteLength;
        const fontDefinition = await inspectBinary(data, signal, parser, true);
        signal?.throwIfAborted();
        if (AFFOPageFontUtils.hasVerifiedAxes(fontDefinition)) return { fontDefinition, started, bytes };
        fail('Unreadable font tables');
        continue;
      }
      const response = await AFFOBackgroundFontRuntime.handleFetchMessage({ url, binary: true }, signal);
      signal?.throwIfAborted();
      if (!response?.ok || !response.data) {
        fail('Download failed');
        continue;
      }
      if (!AFFOPageFontUtils.detectFontBinaryFormat(response.data)) {
        fail('Invalid font');
        affoDebugWarn('[AFFO Background] Page font response has an unsupported binary signature:', url);
        continue;
      }
      const started = performance.now();
      const fontDefinition = sources ? await inspectBinary(response.data, signal, parser)
        : await AFFOPageFontUtils.buildFontBinaryAxisDefinition(response.data);
      signal?.throwIfAborted();
      if (sources && !AFFOPageFontUtils.hasVerifiedAxes(fontDefinition)) {
        fail('Unreadable font tables');
        continue;
      }
      if (!embed) return { fontDefinition, started, bytes: response.data.byteLength };
      const dataUrl = arrayBufferToPageFontDataUrl(response.data, url);
      return {
        rule: AFFOPageFontUtils.replaceFontFaceUrl(rule, url, dataUrl),
        fontDefinition
      };
    } catch (e) {
      signal?.throwIfAborted();
      if (/^HTTP [0-9]{3}$/.test(e?.message)) fail(e.message);
      else if (e?.name === 'AbortError' || e?.name === 'TimeoutError') fail('Timeout');
      else if (e?.message === 'Font worker failed') fail(e.message);
      else fail(embedded ? 'Invalid font' : 'Download failed');
      affoDebugWarn('[AFFO Background] Font inspection failed:', /^data:/i.test(url) ? 'embedded font' : url, e);
    }
  }
  if (failures.length) {
    const weight = AFFOFontFaceUtils.getDescriptorValue(rule, 'font-weight') || '400';
    const style = AFFOFontFaceUtils.getDescriptorValue(rule, 'font-style') || 'normal';
    for (const failure of failures) failure.face = weight + ' ' + style;
  }
  return {
    rule, failures,
    fontDefinition: { axes: [], defaults: {}, ranges: {} }
  };
}

async function resolvePageFont(msg, sender, signal) {
  signal?.throwIfAborted();
  const fontName = AFFOPageFontUtils.cleanFontFamilyName(msg.fontName);
  if (!fontName) return { success: false, error: 'Missing detected font family' };

  const rules = [];
  (Array.isArray(msg.fontFaceRules) ? msg.fontFaceRules : []).forEach(entry => {
    if (!entry || typeof entry.cssText !== 'string') return;
    appendUniquePageFontRules(
      rules,
      AFFOPageFontUtils.extractMatchingFontFaceRules(entry.cssText, fontName, entry.baseUrl || msg.pageUrl)
    );
  });

  appendUniquePageFontRules(
    rules,
    AFFOPageFontUtils.buildCapturedFontFaceRules(fontName, msg.capturedFontFaces)
  );

  if (rules.length === 0) {
    const stylesheetQueue = AFFOPageFontUtils.rankStylesheetUrls(msg.stylesheetUrls, fontName)
      .slice(0, PAGE_FONT_STYLESHEET_FETCH_LIMIT);
    const queuedStylesheets = new Set(stylesheetQueue);
    let stylesheetIndex = 0;
    let stylesheetFetchCount = 0;

    while (stylesheetIndex < stylesheetQueue.length &&
        stylesheetFetchCount < PAGE_FONT_STYLESHEET_FETCH_LIMIT) {
      const url = stylesheetQueue[stylesheetIndex++];
      stylesheetFetchCount += 1;
      try {
        const response = await AFFOBackgroundFontRuntime.handleFetchMessage({ url, binary: false }, signal);
        if (!response || !response.ok || typeof response.data !== 'string') continue;
        appendUniquePageFontRules(
          rules,
          AFFOPageFontUtils.extractMatchingFontFaceRules(response.data, fontName, url)
        );
        if (rules.length > 0) break;

        const importedUrls = AFFOPageFontUtils.extractStylesheetImportUrls(response.data, url)
          .filter(importedUrl => !queuedStylesheets.has(importedUrl));
        importedUrls.forEach(importedUrl => queuedStylesheets.add(importedUrl));
        stylesheetQueue.splice(stylesheetIndex, 0, ...importedUrls);
      } catch (e) {
        signal?.throwIfAborted();
        affoDebugWarn('[AFFO Background] Page font stylesheet fetch failed:', url, e);
      }
    }
  }

  if (rules.length === 0) {
    const dynamicRule = AFFOPageFontUtils.buildAdobeDynamicFontFaceRule(
      fontName,
      msg.fontResourceUrls
    );
    if (dynamicRule) rules.push(dynamicRule);
  }

  if (rules.length === 0) {
    return {
      success: false,
      error: `Could not find a reusable @font-face rule for ${fontName}`
    };
  }

  const selectedRule = AFFOPageFontUtils.selectBestFontFaceRule(rules, msg.fontWeight, msg.fontStyle);
  if (msg.type === 'affoInspectPageFontAxes') {
    const { fontDefinition } = await readFontSource(selectedRule, false, signal);
    return AFFOPageFontUtils.hasVerifiedAxes(fontDefinition)
      ? {
          success: true,
          axes: fontDefinition.axes,
          defaults: fontDefinition.defaults,
          ranges: fontDefinition.ranges,
          weightRange: fontDefinition.ranges.wght
        }
      : { success: false };
  }

  const embedded = await readFontSource(selectedRule, true);
  const fontDefinition = AFFOPageFontUtils.mergeAxisDefinitions(
    embedded.fontDefinition,
    AFFOPageFontUtils.buildFontFaceAxisDefinition(selectedRule)
  );
  const variableAxes = {};
  fontDefinition.axes.forEach(axis => {
    const value = Number(msg.variableAxes && msg.variableAxes[axis]);
    if (Number.isFinite(value)) variableAxes[axis] = value;
  });
  const config = {
    fontName,
    fontSize: 17,
    lineHeight: 1.45,
    variableAxes,
    fontFaceRule: embedded.rule
  };
  const fontWeight = Number(msg.fontWeight);
  if (msg.fontWeight != null && Number.isFinite(fontWeight) && fontWeight > 0) {
    config.fontWeight = fontWeight;
  }
  if (msg.fontOpticalSizing === 'none') config.fontOpticalSizing = 'none';
  if (msg.fontStyle === 'italic') config.fontStyle = 'italic';

  const sourceTabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
  const sourceUrl = (sender && sender.tab && sender.tab.url) || String(msg.pageUrl || '');
  let domain = '';
  try {
    domain = new URL(sourceUrl).hostname;
  } catch (_) { }

  await browser.storage.local.set({
    [androidEditors ? FACEOFF_PAGE_FONT_DRAFT_KEY + ':' + sourceTabId : FACEOFF_PAGE_FONT_DRAFT_KEY]: {
      createdAt: Date.now(),
      sourceTabId,
      sourceUrl,
      config,
      fontDefinition
    }
  });

  return { success: true, sourceTabId, domain, fontName };
}

async function inspectFamily(msg, signal, scan) {
  signal?.throwIfAborted();
  if (msg.type === 'affoGoogleFontInstances') {
    const url = await AFFOBackgroundFontRuntime.resolveCss2Url(msg.fontName, { fallbackWhenMissing: false });
    if (!url) return [];
    const response = await AFFOBackgroundFontRuntime.handleFetchMessage({ url, binary: false }, signal);
    if (!response?.ok) return [];
    const { metadata } = await readFamilyAxes(response.data, true, signal);
    return metadata.instances || [];
  }
  const entry = msg.fontName && await AFFOFontCatalog.lookup(msg.fontName, { inspection: true });
  if (entry?.metadata) return entry.metadata;
  const { metadata, complete } = await readFamilyAxes(entry?.rule || msg.fontFaceRule || '', false, signal, scan?.onFile, scan?.parser);
  signal?.throwIfAborted();
  if (entry && complete) {
    const record = { name: msg.fontName, hash: entry.hash, metadata };
    if (scan) scan.batch.push(record);
    else await AFFOFontCatalog.saveBatch([record]);
  }
  return complete ? metadata : { ...metadata, incomplete: true };
}

// Keep one port for a scan. Each family still yields its queue slot to
// interactive requests. Never persist a partial family on Stop or disconnect.
async function scanCustomFonts(names, signal, report) {
  const scan = {
    batch: [],
    parser: createScanParser(signal),
    onFile(failures) {
      if (failures) scan.failures.push(...failures);
      report({ file: true });
    }
  };
  const { batch } = scan;
  let incomplete = 0;
  async function flush() {
    if (batch.length) await AFFOFontCatalog.saveBatch(batch.splice(0));
  }
  try {
    for (const fontName of names) {
      signal.throwIfAborted();
      scan.failures = [];
      const metadata = await scheduleInspection(() =>
        inspectFamily({ fontName }, signal, scan), signal);
      signal.throwIfAborted();
      if (metadata.incomplete) incomplete++;
      report(metadata.incomplete ? { fontName, incomplete: true, failures: scan.failures } : { fontName, incomplete: false });
      if (batch.length >= 8) await flush();
    }
    return { incomplete };
  } finally {
    scan.parser?.close();
    await flush();
  }
}

// Disconnecting the request port (including closing Settings) releases
// queued work and aborts the current fetch, even while awaiting its body.
browser.runtime.onConnect?.addListener(port => {
  if (port.name !== 'affo-inspection') return;
  const controller = new AbortController();
  const { signal } = controller;
  let connected = true;
  port.onDisconnect.addListener(() => {
    connected = false;
    controller.abort();
  });
  port.onMessage.addListener(msg => {
    // Stop keeps the port open for acknowledgment after the last batch
    // commits. Closing the tab still cancels without needing a reply.
    if (msg.type === 'affoStopCustomFontScan') {
      controller.abort();
      return;
    }
    const run = msg.type === 'affoInspectPageFontAxes'
      ? () => resolvePageFont(msg, port.sender, signal)
      : () => inspectFamily(msg, signal);
    const request = msg.type === 'affoScanCustomFonts'
      ? scanCustomFonts(msg.names, signal, progress => port.postMessage({ progress }))
      : scheduleInspection(run, signal);
    request.then(
      result => { if (connected) port.postMessage({ result }); },
      error => {
        if (!connected) return;
        if (signal.aborted && error === signal.reason) port.postMessage({ result: { stopped: true } });
        else port.postMessage({ error: error.message });
      }
    );
  });
});

// Editor identity lives in the tab URL so an event-page restart loses no pairings.
const androidEditors = /Android/i.test(navigator.userAgent) && /Firefox\//i.test(navigator.userAgent);
function editorSourceId(tab) {
  if (!['popup.html', 'editor-return.html'].some(path => tab?.url?.startsWith(browser.runtime.getURL(path) + '?'))) return null;
  const id = new URL(tab.url).searchParams.get('sourceTabId');
  return id && /^\d+$/.test(id) ? Number(id) : null;
}

async function openAndroidEditor(source) {
  if (source?.id == null || editorSourceId(source) != null) return { success: false };
  return navigator.locks.request('affo-editor-' + source.id, async () => {
    const tabs = await browser.tabs.query({});
    if (!tabs.some(tab => tab.id === source.id)) return { success: false };
    const existing = tabs.find(tab => editorSourceId(tab) === source.id);
    if (existing) {
      await browser.tabs.update(existing.id, { active: true });
      return { success: true, tabId: existing.id };
    }
    const url = new URL(browser.runtime.getURL('editor-return.html'));
    url.searchParams.set('sourceTabId', source.id);
    const editor = await browser.tabs.create({ url: url.href, active: true });
    return { success: true, tabId: editor.id };
  });
}

if (androidEditors) {
  browser.action.onClicked.addListener(tab => openAndroidEditor(tab).catch(console.error));
  browser.action.setPopup({ popup: '' }).catch(console.error);
  browser.tabs.onRemoved.addListener(async id => {
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      if (editorSourceId(tab) === id) await browser.tabs.remove(tab.id);
    }
    // X activates the article before removing the editor. Its visibility
    // check may have seen the editor still open, so update the visible mask.
    for (const tab of tabs) {
      if (tab.active && /^https?:/.test(tab.url)) {
        await AFFOMessaging.sendTabMessage(browser, tab.id, {
          type: 'affoEditorState', open: tabs.some(editor => editorSourceId(editor) === tab.id)
        }, { ignoreNoReceiver: true }).catch(error => affoDebugWarn('Editor indicator update failed', error));
      }
    }
    await browser.storage.local.remove(FACEOFF_PAGE_FONT_DRAFT_KEY + ':' + id);
  });
}

async function handleEditorMessage(msg, editor) {
  const sourceId = editorSourceId(editor);
  if (sourceId == null) return { success: false };
  if (msg.type === 'affoReturnToSource') {
    try {
      await browser.tabs.update(sourceId, { active: true });
    } catch (_) {
      // The article may have closed while the editor was being restored.
      await browser.tabs.remove(editor.id);
      return;
    }
    if (msg.close) await browser.tabs.remove(editor.id);
  } else if (['faceoff', 'third-man-in', 'body-contact'].includes(msg.mode)) {
    // Finish queued writes even if the editor closes immediately after input.
    await navigator.locks.request('affo-ui-state', async () => {
      const { affoUIState = {} } = await browser.storage.local.get('affoUIState');
      affoUIState[msg.mode] = msg.state;
      await browser.storage.local.set({ affoUIState });
    });
  }
  return { success: true };
}

async function handleAffoRuntimeMessage(msg, sender) {
    if (msg.type === 'affoEditorState' && androidEditors) {
      const tabs = await browser.tabs.query({});
      return { open: tabs.some(tab => editorSourceId(tab) === sender.tab.id) };
    }
    if ((msg.type === 'openPopup' || msg.type === 'openPopupFallback') && androidEditors) {
      return openAndroidEditor(sender.tab);
    }
    if ((msg.type === 'affoReturnToSource' || msg.type === 'affoSaveEditorMode') && androidEditors) {
      return handleEditorMessage(msg, sender.tab);
    }
    if (msg.type === 'affoOpenOptionsPage') {
      try {
        const optionsUrl = browser.runtime.getURL('options.html') + (msg.axes ? '#axis-overrides' : '');
        const tab = await browser.tabs.create({ url: optionsUrl, active: true });
        if (tab && tab.id != null && typeof browser.tabs.update === 'function') {
          await browser.tabs.update(tab.id, { active: true });
        }
        return { ok: true };
      } catch (e) {
        console.error('[AFFO Background] Could not open options page:', e);
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

  try {
    // Handle cache flush requests
    if (msg.type === 'flushFontCache') {
      await AFFOBackgroundFontRuntime.flushCacheWrites();
      return { ok: true };
    }

    if (msg.type === 'clearFontCache') {
      binaryAxes.clear();
      await AFFOBackgroundFontRuntime.clearCache();
      await globalThis.AFFOFontCatalog?.clearAxes();
      return { ok: true };
    }

    if (msg.type === 'getFontCacheInfo') {
      return AFFOBackgroundFontRuntime.getCacheInfo();
    }

    if (msg.type === 'affoGDriveAuth') {
      try {
        await assertSyncDataCollectionConsent();
        return await startGDriveAuth();
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoGDriveDisconnect') {
      try {
        return await disconnectGDrive();
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoSyncSetBackend') {
      try {
        return await setSyncBackendSelection(msg.backend);
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoWebDavConnect') {
      try {
        await assertSyncDataCollectionConsent();
        return await connectWebDav(msg.config);
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoWebDavDisconnect') {
      try {
        return await disconnectWebDav();
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoWebDavTest') {
      try {
        await assertSyncDataCollectionConsent();
        return await testWebDavConnection(msg.config);
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoClearLocalSync') {
      try {
        await browser.storage.local.remove(SYNC_META_KEY);
        cachedAppFolderId = null;
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoSyncNow') {
      try {
        await assertSyncDataCollectionConsent();
        return await enqueueSync({ notifyOnError: true, mode: msg.mode });
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoSyncRetry') {
      try {
        await assertSyncDataCollectionConsent();
        return await enqueueSync({ notifyOnError: true });
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    }

    // Handle toolbar options requests
    if (msg.type === 'getToolbarOptions') {
      try {
        const result = await browser.storage.local.get([
          'affoToolbarEnabled',
          'affoToolbarWidth',
          'affoToolbarHeight',
          'affoToolbarPosition',
          'affoToolbarTransparency',
          'affoToolbarGap'
        ]);
        affoDebugLog('[AFFO Background] Returning toolbar options:', result);
        return result;
      } catch (e) {
        affoDebugWarn('[AFFO Background] Error getting toolbar options:', e);
        return {};
      }
    }

    if (msg.type === 'resolveCss2Url') {
      try {
        const css2Url = await AFFOBackgroundFontRuntime.resolveCss2Url(msg.fontName, {
          fallbackWhenMissing: !!msg.fallbackWhenMissing
        });
        return { ok: true, css2Url };
      } catch (e) {
        affoDebugWarn('[AFFO Background] css2 URL resolution failed:', e);
        return { ok: false, css2Url: '', error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoWarmFontFace') {
      return AFFOBackgroundFontRuntime.warmFontFace({
        fontName: msg.fontName,
        fontConfig: msg.fontConfig || {}
      });
    }

    if (msg.type === 'affoCatalog') return AFFOFontCatalog.list();
    if (msg.type === 'affoCatalogFamily') return AFFOFontCatalog.lookup(msg.fontName, { metadataOnly: msg.metadataOnly === true });
    if (msg.type === 'affoGoogleFamilyInfo') return AFFOBackgroundFontRuntime.getGoogleFamilyInfo(msg.fontName);
    if (msg.type === 'affoCustomFontAxes' || msg.type === 'affoGoogleFontInstances') {
      return scheduleInspection(() => inspectFamily(msg));
    }

    if (msg.type === 'affoPrepareFaceoffPageFont' || msg.type === 'affoInspectPageFontAxes') {
      try {
        return await scheduleInspection(() => resolvePageFont(msg, sender));
      } catch (e) {
        console.error('[AFFO Background] Could not prepare page font for Face-off:', e);
        return { success: false, error: e && e.message ? e.message : String(e) };
      }
    }

    if (msg.type === 'affoEnsureWhatFontScripts') {
      try {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        if (tabId == null) {
          return { success: false, error: 'Missing sender tab' };
        }
        const target = { tabId };
        if (sender && typeof sender.frameId === 'number') {
          target.frameIds = [sender.frameId];
        }
        const existingResults = await AFFOMessaging.executeScript(browser, {
          target,
          func: () => {
            const host = document.getElementById('__whatfont_shadow_host');
            return window._WHATFONT === true && !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control'));
          }
        });
        if (existingResults && existingResults[0]) {
          return { success: true };
        }
        await AFFOMessaging.executeScript(browser, { target, files: ['jquery.js', 'whatfont_core.js'] });
        const cssUrl = browser.runtime.getURL('wf.css');
        const activationResults = await AFFOMessaging.executeScript(browser, {
          target,
          func: (cssUrl) => {
            try {
              var host = document.getElementById('__whatfont_shadow_host');
              if (window._WHATFONT === true && host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control')) {
                return { success: true, alreadyActive: true };
              }

              var jq = null;
              if (typeof window.jQuery === 'function') {
                jq = window.jQuery;
              } else if (typeof window.$ === 'function' && window.$.fn && window.$.fn.jquery) {
                jq = window.$;
              }

              if (!jq) {
                return { success: false, error: 'jQuery was not available after injection' };
              }
              if (typeof window._whatFont !== 'function') {
                return { success: false, error: '_whatFont was not available after injection' };
              }

              if (typeof window.WhatFont === 'undefined') {
                window.WhatFont = window._whatFont();
              }
              if (typeof window.WhatFont.setJQuery === 'function') {
                window.WhatFont.setJQuery(jq);
              }
              window.WhatFont.setCSSURL(cssUrl);
              window.WhatFont.init();
              host = document.getElementById('__whatfont_shadow_host');

              return {
                success: window._WHATFONT === true && !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control')),
                active: window._WHATFONT === true,
                hasControl: !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control'))
              };
            } catch (e) {
              return { success: false, error: e && e.message ? e.message : String(e) };
            }
          },
          args: [cssUrl]
        });
        const activation = activationResults && activationResults[0];
        if (!activation || !activation.success) {
          return {
            success: false,
            error: activation && activation.error ? activation.error : 'Unable to activate WhatFont'
          };
        }
        return { success: true };
      } catch (e) {
        console.error('[AFFO Background] WhatFont script injection failed:', e);
        return { success: false, error: e && e.message ? e.message : String(e) };
      }
    }

    // Handle toolbar popup opening requests
    if (msg.type === 'openPopup') {
      affoDebugLog('[AFFO Background] Received openPopup request');
      affoDebugLog('[AFFO Background] User agent:', navigator.userAgent);
      affoDebugLog('[AFFO Background] Available APIs:', Object.keys(browser.action || {}));

      try {
        affoDebugLog('[AFFO Background] Attempting action.openPopup()...');

        // For Firefox Android, try the standard API
        if (browser.action && browser.action.openPopup) {
          await browser.action.openPopup();
          affoDebugLog('[AFFO Background] action.openPopup() call completed');
          return { success: true, method: 'action.openPopup' };
        } else {
          affoDebugWarn('[AFFO Background] action.openPopup not available');
          return { success: false, error: 'action.openPopup not available' };
        }
      } catch (e) {
        console.error('[AFFO Background] action.openPopup() failed:', e.message);
        console.error('[AFFO Background] Full error:', e);
        return { success: false, error: e.message };
      }
    }

    // Handle close current tab requests
    if (msg.type === 'closeCurrentTab') {
      try {
        affoDebugLog('[AFFO Background] Closing current tab');
        const tabId = sender.tab ? sender.tab.id : null;
        if (tabId) {
          await browser.tabs.remove(tabId);
          affoDebugLog('[AFFO Background] Tab closed successfully');
          return { success: true };
        } else {
          affoDebugWarn('[AFFO Background] No sender tab found');
          return { success: false, error: 'No sender tab found' };
        }
      } catch (e) {
        console.error('[AFFO Background] Error closing tab:', e);
        return { success: false, error: e.message };
      }
    }

    // Handle getting current tab info
    if (msg.type === 'getCurrentTab') {
      try {
        if (sender && sender.tab && sender.tab.id != null) {
          return { success: true, tabId: sender.tab.id, url: sender.tab.url };
        }

        const queries = [
          { active: true, currentWindow: true },
          { active: true, lastFocusedWindow: true },
          { active: true }
        ];
        for (const queryInfo of queries) {
          const tabs = await browser.tabs.query(queryInfo).catch(() => []);
          const tab = tabs.find(candidate => candidate && /^https?:\/\//.test(candidate.url || ''))
            || tabs.find(candidate => candidate && candidate.id != null)
            || tabs[0];
          if (tab && tab.id != null) {
            return { success: true, tabId: tab.id, url: tab.url };
          }
        }
        return { success: false, error: 'No active tab found' };
      } catch (e) {
        console.error('[AFFO Background] Error getting current tab:', e);
        return { success: false, error: e.message };
      }
    }

    // Handle fallback popup opening (open in new tab/window)
    if (msg.type === 'openPopupFallback') {
      try {
        affoDebugLog('[AFFO Background] Attempting fallback: open popup in new tab');

        // For Firefox Android, open the popup HTML in a new tab since popups don't exist
        let popup = browser.runtime.getURL('popup.html');

        // If domain and sourceTabId are provided, pass them as URL parameters
        const params = new URLSearchParams();
        if (msg.domain) {
          params.set('domain', msg.domain);
          affoDebugLog('[AFFO Background] Added domain parameter:', msg.domain);
        }
        if (msg.sourceTabId) {
          params.set('sourceTabId', msg.sourceTabId.toString());
          affoDebugLog('[AFFO Background] Added sourceTabId parameter:', msg.sourceTabId);
        }

        if (params.toString()) {
          popup += '?' + params.toString();
        }

        affoDebugLog('[AFFO Background] Popup URL:', popup);

        const tab = await browser.tabs.create({
          url: popup,
          active: true // Make sure the tab is focused
        });
        affoDebugLog('[AFFO Background] Tab created:', tab);
        return { success: true, tabId: tab.id, url: popup };
      } catch (e) {
        console.error('[AFFO Background] Could not open popup fallback:', e);
        console.error('[AFFO Background] Error details:', e);
        return { success: false, error: e.message };
      }
    }

    if (msg.type === 'affoInsertPageCss' || msg.type === 'affoRemovePageCss' || msg.type === 'affoClearPageCss') {
      try {
        // An Android popup opened as an extension tab has its own sender.tab.
        // Popup insert/remove operations explicitly name the original page tab.
        const tabId = msg.type === 'affoClearPageCss' ? sender.tab && sender.tab.id : msg.tabId;
        if (tabId == null) return { success: false, error: 'Missing tab' };
        if (msg.type === 'affoClearPageCss') await clearTrackedPageCss(tabId);
        else {
          if (typeof msg.css !== 'string' || !msg.css.trim()) return { success: false, error: 'Missing CSS' };
          await updateTrackedPageCss(tabId, msg.css, msg.type === 'affoInsertPageCss');
        }
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    }

    // Content scripts resolve Sroulette locally, then ask background to inject
    // user-origin CSS so page style churn cannot temporarily outrank AFFO.
    if (msg.type === 'affoInsertSrouletteCss') {
      try {
        const tabId = sender.tab ? sender.tab.id : null;
        const { fontType: target, css } = msg;

        if (tabId == null || !isSrouletteCssTarget(target) || typeof css !== 'string' || !css.trim()) {
          return { success: false, error: 'Missing required parameters' };
        }

        const inserted = await insertTrackedSrouletteCss(tabId, target, css);
        return inserted ? { success: true } : { success: false, error: 'Invalid Sroulette CSS request' };
      } catch (e) {
        console.error('[AFFO Background] Sroulette CSS injection failed:', e);
        return { success: false, error: e.message };
      }
    }

    if (msg.type === 'affoRemoveSrouletteCss') {
      try {
        const tabId = sender.tab ? sender.tab.id : null;
        if (tabId == null) return { success: false, error: 'Missing tab' };
        const targets = Array.isArray(msg.fontTypes) ? msg.fontTypes.filter(isSrouletteCssTarget) : null;
        await removeTrackedSrouletteCss(tabId, targets);
        return { success: true };
      } catch (e) {
        console.error('[AFFO Background] Sroulette CSS cleanup failed:', e);
        return { success: false, error: e.message };
      }
    }

    // Quick Pick targets a TMI panel when switching away from Body Contact.
    function clearQuickPickBodyMode(entry, position) {
      if (!globalThis.AFFOSroulette.TMI_TARGET_LIST.includes(position)) return;
      delete entry.body;
      clearSrouletteIntentForTarget(entry, 'body');
    }

    // Handle quick-apply favorite from toolbar
    if (msg.type === 'quickApplyFavorite') {
      try {
        const { fontConfig, position } = msg;
        let origin = msg.origin;
        const tabId = sender.tab ? sender.tab.id : null;

        if (!origin || !fontConfig || !position || !tabId) {
          return { success: false, error: 'Missing required parameters' };
        }

        // Build payload (simple version - includes only needed properties)
        const payload = {
          fontName: fontConfig.fontName
        };
        if (fontConfig.fontSizeScale != null) payload.fontSizeScale = fontConfig.fontSizeScale;
        else if (fontConfig.fontSize) payload.fontSize = fontConfig.fontSize;
        if (fontConfig.lineHeight) payload.lineHeight = fontConfig.lineHeight;
        if (fontConfig.letterSpacing != null) payload.letterSpacing = fontConfig.letterSpacing;
        if (fontConfig.fontWeight) payload.fontWeight = fontConfig.fontWeight;
        if (fontConfig.fontOpticalSizing === 'auto' || fontConfig.fontOpticalSizing === 'none') payload.fontOpticalSizing = fontConfig.fontOpticalSizing;
        if (fontConfig.fontStyle === 'italic') payload.fontStyle = 'italic';
        if (fontConfig.fontColor) payload.fontColor = fontConfig.fontColor;
        if (fontConfig.variableAxes) payload.variableAxes = fontConfig.variableAxes;
        if (fontConfig.fontSource === 'local') payload.fontSource = 'local';

        // Save to storage
        const result = await browser.storage.local.get([APPLY_MAP_KEY]);
        const applyMap = result[APPLY_MAP_KEY] || {};
        if (sender.tab && sender.tab.url) origin = globalThis.AFFOScopeUtils.resolveKey(applyMap, sender.tab.url);
        if (applyMap[origin]?.lineChange?.length) {
          return { success: false, error: 'Switch modes in the popup to clear Line Change substitutions.' };
        }
        if (!applyMap[origin]) applyMap[origin] = {};
        clearQuickPickBodyMode(applyMap[origin], position);
        applyMap[origin][position] = payload;
        clearSrouletteIntentForTarget(applyMap[origin], position);

        await browser.storage.local.set({ [APPLY_MAP_KEY]: applyMap });
        await removeTrackedSrouletteCss(tabId, [position]);

        // Run DOM walker via content script message
        await browser.tabs.sendMessage(tabId, { type: 'runElementWalker', fontType: position });

        // Generate and inject CSS
        const css = generateThirdManInCSS(position, payload);
        await insertTrackedPageCss(tabId, css);

        affoDebugLog('[AFFO Background] Quick-apply font applied to', position, 'on', origin);
        return { success: true };
      } catch (e) {
        console.error('[AFFO Background] Quick-apply failed:', e);
        return { success: false, error: e.message };
      }
    }

    // Add a single Line Change rule using the page's currently predominant font
    // as Sub out and the tapped favorite as Sub in.
    if (msg.type === 'quickApplyLineChangeFavorite') {
      try {
        const { fontConfig, pool } = msg;
        const tab = sender.tab;
        const srouletteTarget = globalThis.AFFOSroulette.isPool(pool);
        if ((!srouletteTarget && (!fontConfig || !fontConfig.fontName)) || !tab?.id || !tab.url) {
          return { success: false, error: 'Missing required parameters' };
        }

        const state = await browser.tabs.sendMessage(tab.id, { type: 'affoLineChange', action: 'list' });
        const source = String(state?.preferredFamily || '').trim();
        if (!source) return { success: false, error: 'Could not detect a predominant page font.' };

        const result = await browser.storage.local.get(APPLY_MAP_KEY);
        const applyMap = result[APPLY_MAP_KEY] || {};
        const origin = globalThis.AFFOScopeUtils.resolveKey(applyMap, tab.url);
        const entry = applyMap[origin] || {};
        // Line Change is mutually exclusive with the other application modes.
        // Quick Pick owns this transition for the resolved scope, so users do
        // not need to open the popup and clear those settings first.
        delete entry.body;
        delete entry.serif;
        delete entry.sans;
        delete entry.mono;
        delete entry.sroulette;

        let target;
        if (srouletteTarget) {
          target = { kind: 'sroulette', pool };
        } else {
          target = { fontName: fontConfig.fontName };
          if (fontConfig.fontSizeScale != null) target.fontSizeScale = fontConfig.fontSizeScale;
          else if (fontConfig.fontSize) target.fontSize = fontConfig.fontSize;
          if (fontConfig.lineHeight) target.lineHeight = fontConfig.lineHeight;
          if (fontConfig.letterSpacing != null) target.letterSpacing = fontConfig.letterSpacing;
          if (fontConfig.fontWeight) target.fontWeight = fontConfig.fontWeight;
          if (fontConfig.fontOpticalSizing === 'auto' || fontConfig.fontOpticalSizing === 'none') target.fontOpticalSizing = fontConfig.fontOpticalSizing;
          if (fontConfig.fontStyle === 'italic') target.fontStyle = 'italic';
          if (fontConfig.fontColor) target.fontColor = fontConfig.fontColor;
          if (fontConfig.variableAxes) target.variableAxes = fontConfig.variableAxes;
          if (fontConfig.fontSource === 'local') target.fontSource = 'local';
        }

        entry.lineChange = [{ source, target }];
        applyMap[origin] = entry;
        await browser.storage.local.set({ [APPLY_MAP_KEY]: applyMap });
        return {
          success: true,
          source,
          fontName: srouletteTarget ? globalThis.AFFOSroulette.getPoolLabel(pool) : target.fontName
        };
      } catch (e) {
        console.error('[AFFO Background] Quick-apply Line Change failed:', e);
        return { success: false, error: e.message };
      }
    }

    // Handle quick-apply Sroulette intent from toolbar. The stored value is only
    // the synced on/off intent; content.js resolves a fresh random font locally.
    if (msg.type === 'quickApplySroulette') {
      try {
        const { position, pool } = msg;
        let origin = msg.origin;
        const tabId = sender.tab ? sender.tab.id : null;

        if (!origin || !isSrouletteTarget(position) || !isSroulettePool(pool) || !tabId) {
          return { success: false, error: 'Missing required parameters' };
        }

        const result = await browser.storage.local.get(APPLY_MAP_KEY);
        const applyMap = result[APPLY_MAP_KEY] || {};
        if (sender.tab && sender.tab.url) origin = globalThis.AFFOScopeUtils.resolveKey(applyMap, sender.tab.url);
        if (applyMap[origin]?.lineChange?.length) {
          return { success: false, error: 'Switch modes in the popup to clear Line Change substitutions.' };
        }
        if (!applyMap[origin]) applyMap[origin] = {};

        clearQuickPickBodyMode(applyMap[origin], position);
        if (!setSrouletteIntentForTarget(applyMap[origin], position, pool)) {
          return { success: false, error: 'Invalid Sroulette target' };
        }

        await browser.storage.local.set({ [APPLY_MAP_KEY]: applyMap });

        affoDebugLog('[AFFO Background] Quick-apply Sroulette set', pool, 'pool for', position, 'on', origin);
        return { success: true };
      } catch (e) {
        console.error('[AFFO Background] Quick-apply Sroulette failed:', e);
        return { success: false, error: e.message };
      }
    }

    // Handle font fetching requests
    if (!msg || msg.type !== 'affoFetch') return;
    return AFFOMessaging.encodeBinaryResponse(await AFFOBackgroundFontRuntime.handleFetchMessage(msg));
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

if (typeof self !== 'undefined') {
  self.affoHandleRuntimeMessage = handleAffoRuntimeMessage;
} else if (typeof globalThis !== 'undefined') {
  globalThis.affoHandleRuntimeMessage = handleAffoRuntimeMessage;
}

browser.runtime.onMessage.addListener((msg, sender) => handleAffoRuntimeMessage(msg, sender));

// Listen for toolbar option changes and notify content scripts
browser.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  const cssChange = changes[CUSTOM_FONTS_CSS_KEY];
  if (cssChange && cssChange.newValue !== cssChange.oldValue && globalThis.AFFOFontCatalog) {
    AFFOFontCatalog.replace(cssChange.newValue).catch(error => console.error('Font catalog refresh failed', error));
  }
  const davIdentity = (config) => config && JSON.stringify([
    (config.serverUrl || '').trim().replace(/\/+$/, ''),
    config.anonymous ? '' : config.username || ''
  ]);
  const davConfigChange = changes[WEBDAV_CONFIG_KEY];
  const davIdentityChanged = davConfigChange?.oldValue
    && davIdentity(davConfigChange.oldValue) !== davIdentity(davConfigChange.newValue);
  const driveSuffixChange = changes[GDRIVE_FOLDER_SUFFIX_KEY];
  const driveFolderChanged = driveSuffixChange
    && buildSyncFolderName(driveSuffixChange.oldValue) !== buildSyncFolderName(driveSuffixChange.newValue);
  if (davIdentityChanged || changes[WEBDAV_FOLDER_SUFFIX_KEY] || driveFolderChanged) {
    const current = await browser.storage.local.get([SYNC_BACKEND_KEY, WEBDAV_FOLDER_SUFFIX_KEY, GDRIVE_FOLDER_SUFFIX_KEY]);
    const previous = { ...current };
    for (const key of [WEBDAV_FOLDER_SUFFIX_KEY, GDRIVE_FOLDER_SUFFIX_KEY]) {
      if (changes[key]) previous[key] = changes[key].oldValue;
    }
    if ((current[SYNC_BACKEND_KEY] === 'webdav'
        && (davIdentityChanged || resolveWebDavFolderName(previous) !== resolveWebDavFolderName(current)))
        || (current[SYNC_BACKEND_KEY] === 'gdrive' && driveFolderChanged)) {
      await queueSyncMetaMutation(clearSyncRemoteState);
    }
  }
  if (changes[BLOCK_JAVASCRIPT_DOMAINS_KEY]) {
    const nextValue = changes[BLOCK_JAVASCRIPT_DOMAINS_KEY].newValue;
    blockJavaScriptDomains = Array.isArray(nextValue)
      ? AFFOBlockJavascriptUtils.normalizeDomains(nextValue)
      : AFFOBlockJavascriptUtils.DEFAULT_DOMAINS.slice();
    try {
      await updateBlockJavaScriptDynamicRule();
    } catch (error) {
      affoDebugWarn('[AFFO Background] Failed to update Block JavaScript dynamic rule:', error);
    }
  }
  if (driveFolderChanged) {
    cachedAppFolderId = null;
  }
  if (changes.gfMetadataCache || changes.gfMetadataTimestamp) {
    AFFOBackgroundFontRuntime.resetGfMetadataCache();
  }
  // Consume any sync-originated writes up front so they are not mistaken for
  // user edits (and re-marked modified, causing sync feedback loops).
  const syncManagedKeys = new Set();
  for (const key of Object.keys(changes)) {
    if (consumeSyncWrite(key, changes[key])) syncManagedKeys.add(key);
  }
  const isUserChange = (key) => !syncManagedKeys.has(key);

  // Only mark items modified when data actually changed (avoid unnecessary sync cycles)
  const storageValueChanged = (c) =>
    JSON.stringify(c.oldValue) !== JSON.stringify(c.newValue);

  if (changes[APPLY_MAP_KEY] && storageValueChanged(changes[APPLY_MAP_KEY])) {
    updateAffoBrowserActionTitleForActiveTabs();
  }

  if (changes[APPLY_MAP_KEY] && isUserChange(APPLY_MAP_KEY) && storageValueChanged(changes[APPLY_MAP_KEY])) {
    markApplyMapOriginsModified(changes[APPLY_MAP_KEY]).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update per-domain sync metadata:', e);
      markLocalItemModified(SYNC_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  {
    const favChanged = changes[FAVORITES_KEY] && isUserChange(FAVORITES_KEY) && storageValueChanged(changes[FAVORITES_KEY]);
    const orderChanged = changes[FAVORITES_ORDER_KEY] && isUserChange(FAVORITES_ORDER_KEY) && storageValueChanged(changes[FAVORITES_ORDER_KEY]);
    const tagsChanged = changes[FAVORITE_TAGS_KEY] && isUserChange(FAVORITE_TAGS_KEY) && storageValueChanged(changes[FAVORITE_TAGS_KEY]);
    if (favChanged || orderChanged || tagsChanged) {
      markLocalItemModified(SYNC_FAVORITES_NAME).then(() => scheduleAutoSync());
    }
  }
  if (changes[KNOWN_SERIF_KEY] && isUserChange(KNOWN_SERIF_KEY) && storageValueChanged(changes[KNOWN_SERIF_KEY])) {
    markLocalItemModified(SYNC_KNOWN_SERIF_NAME).then(() => scheduleAutoSync());
  }
  if (changes[KNOWN_SANS_KEY] && isUserChange(KNOWN_SANS_KEY) && storageValueChanged(changes[KNOWN_SANS_KEY])) {
    markLocalItemModified(SYNC_KNOWN_SANS_NAME).then(() => scheduleAutoSync());
  }
  if (changes[INLINE_DOMAINS_KEY] && isUserChange(INLINE_DOMAINS_KEY) && storageValueChanged(changes[INLINE_DOMAINS_KEY])) {
    markDomainOriginArrayModified(changes[INLINE_DOMAINS_KEY], {
      localMetaStorageKey: INLINE_DOMAINS_META_KEY,
      syncArrayFilename: SYNC_INLINE_DOMAINS_NAME,
      syncMetaFilename: SYNC_INLINE_DOMAINS_META_NAME
    }).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update inline-apply domains metadata:', e);
      markLocalItemModified(SYNC_INLINE_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  if (changes[CUSTOM_FONTS_CSS_KEY] && isUserChange(CUSTOM_FONTS_CSS_KEY) && storageValueChanged(changes[CUSTOM_FONTS_CSS_KEY])) {
    markLocalItemModified(SYNC_CUSTOM_FONTS_NAME).then(() => scheduleAutoSync());
  }
  if (changes[WAITFORIT_DOMAINS_KEY] && isUserChange(WAITFORIT_DOMAINS_KEY) && storageValueChanged(changes[WAITFORIT_DOMAINS_KEY])) {
    markDomainOriginArrayModified(changes[WAITFORIT_DOMAINS_KEY], {
      localMetaStorageKey: WAITFORIT_DOMAINS_META_KEY,
      syncArrayFilename: SYNC_WAITFORIT_DOMAINS_NAME,
      syncMetaFilename: SYNC_WAITFORIT_DOMAINS_META_NAME
    }).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update Wait For It domains metadata:', e);
      markLocalItemModified(SYNC_WAITFORIT_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  if (changes[IGNORE_COMMENTS_DOMAINS_KEY] && isUserChange(IGNORE_COMMENTS_DOMAINS_KEY) && storageValueChanged(changes[IGNORE_COMMENTS_DOMAINS_KEY])) {
    markDomainOriginArrayModified(changes[IGNORE_COMMENTS_DOMAINS_KEY], {
      localMetaStorageKey: IGNORE_COMMENTS_DOMAINS_META_KEY,
      syncArrayFilename: SYNC_IGNORE_COMMENTS_DOMAINS_NAME,
      syncMetaFilename: SYNC_IGNORE_COMMENTS_DOMAINS_META_NAME
    }).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update ignore-comments domains metadata:', e);
      markLocalItemModified(SYNC_IGNORE_COMMENTS_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  if (changes[APPLY_AFTER_PARSING_DOMAINS_KEY] && isUserChange(APPLY_AFTER_PARSING_DOMAINS_KEY) && storageValueChanged(changes[APPLY_AFTER_PARSING_DOMAINS_KEY])) {
    const applyAfterParsingChange = changes[APPLY_AFTER_PARSING_DOMAINS_KEY];
    const normalizedChange = {
      oldValue: Array.isArray(applyAfterParsingChange.oldValue)
        ? applyAfterParsingChange.oldValue
        : DEFAULT_APPLY_AFTER_PARSING_DOMAINS,
      newValue: Array.isArray(applyAfterParsingChange.newValue)
        ? applyAfterParsingChange.newValue
        : DEFAULT_APPLY_AFTER_PARSING_DOMAINS
    };
    markDomainOriginArrayModified(normalizedChange, {
      localMetaStorageKey: APPLY_AFTER_PARSING_DOMAINS_META_KEY,
      syncArrayFilename: SYNC_APPLY_AFTER_PARSING_DOMAINS_NAME,
      syncMetaFilename: SYNC_APPLY_AFTER_PARSING_DOMAINS_META_NAME
    }).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update Apply After Parsing domains metadata:', e);
      markLocalItemModified(SYNC_APPLY_AFTER_PARSING_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  if (changes[BLOCK_JAVASCRIPT_DOMAINS_KEY] && isUserChange(BLOCK_JAVASCRIPT_DOMAINS_KEY) && storageValueChanged(changes[BLOCK_JAVASCRIPT_DOMAINS_KEY])) {
    const blockJavaScriptChange = changes[BLOCK_JAVASCRIPT_DOMAINS_KEY];
    const normalizedChange = {
      oldValue: Array.isArray(blockJavaScriptChange.oldValue)
        ? blockJavaScriptChange.oldValue
        : AFFOBlockJavascriptUtils.DEFAULT_DOMAINS,
      newValue: Array.isArray(blockJavaScriptChange.newValue)
        ? blockJavaScriptChange.newValue
        : AFFOBlockJavascriptUtils.DEFAULT_DOMAINS
    };
    markDomainOriginArrayModified(normalizedChange, {
      localMetaStorageKey: BLOCK_JAVASCRIPT_DOMAINS_META_KEY,
      syncArrayFilename: SYNC_BLOCK_JAVASCRIPT_DOMAINS_NAME,
      syncMetaFilename: SYNC_BLOCK_JAVASCRIPT_DOMAINS_META_NAME
    }).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update Block JavaScript domains metadata:', e);
      markLocalItemModified(SYNC_BLOCK_JAVASCRIPT_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  if (changes[SUBSTACK_BEIGE_DISABLED_DOMAINS_KEY] && isUserChange(SUBSTACK_BEIGE_DISABLED_DOMAINS_KEY) && storageValueChanged(changes[SUBSTACK_BEIGE_DISABLED_DOMAINS_KEY])) {
    markDomainOriginArrayModified(changes[SUBSTACK_BEIGE_DISABLED_DOMAINS_KEY], {
      localMetaStorageKey: SUBSTACK_BEIGE_DISABLED_DOMAINS_META_KEY,
      syncArrayFilename: SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_NAME,
      syncMetaFilename: SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_META_NAME
    }).then((changed) => {
      if (changed) scheduleAutoSync();
    }).catch((e) => {
      affoDebugWarn('[AFFO Background] Failed to update Substack Roulette beige disabled domains metadata:', e);
      markLocalItemModified(SYNC_SUBSTACK_BEIGE_DISABLED_DOMAINS_NAME).then(() => scheduleAutoSync());
    });
  }
  if (changes[DETECTION_SKIP_KEY] && isUserChange(DETECTION_SKIP_KEY) && storageValueChanged(changes[DETECTION_SKIP_KEY])) {
    markLocalItemModified(SYNC_DETECTION_SKIP_NAME).then(() => scheduleAutoSync());
  }
  if (changes[PRESERVED_FONTS_KEY] && isUserChange(PRESERVED_FONTS_KEY) && storageValueChanged(changes[PRESERVED_FONTS_KEY])) {
    markLocalItemModified(SYNC_PRESERVED_FONTS_NAME).then(() => scheduleAutoSync());
  }
  if (changes[CUSTOM_FONT_AXES_KEY] && isUserChange(CUSTOM_FONT_AXES_KEY) && storageValueChanged(changes[CUSTOM_FONT_AXES_KEY])) {
    markLocalItemModified(SYNC_CUSTOM_FONT_AXES_NAME).then(() => scheduleAutoSync());
  }
  {
    const rouletteChanged = (changes[SUBSTACK_ROULETTE_KEY] && isUserChange(SUBSTACK_ROULETTE_KEY) && storageValueChanged(changes[SUBSTACK_ROULETTE_KEY]))
      || (changes[SUBSTACK_ROULETTE_SERIF_KEY] && isUserChange(SUBSTACK_ROULETTE_SERIF_KEY) && storageValueChanged(changes[SUBSTACK_ROULETTE_SERIF_KEY]))
      || (changes[SUBSTACK_ROULETTE_SANS_KEY] && isUserChange(SUBSTACK_ROULETTE_SANS_KEY) && storageValueChanged(changes[SUBSTACK_ROULETTE_SANS_KEY]))
      || (changes[SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY] && isUserChange(SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY) && storageValueChanged(changes[SUBSTACK_ROULETTE_LINE_CHANGE_ENABLED_KEY]))
      || (changes[SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY] && isUserChange(SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY) && storageValueChanged(changes[SUBSTACK_ROULETTE_LINE_CHANGE_RULES_KEY]));
    if (rouletteChanged) {
      markLocalItemModified(SYNC_SUBSTACK_ROULETTE_NAME).then(() => scheduleAutoSync());
    }
  }

  // Check if any toolbar options changed
  const toolbarOptionsChanged = {};
  let hasToolbarChanges = false;

  if (changes.affoToolbarEnabled) {
    toolbarOptionsChanged.affoToolbarEnabled = changes.affoToolbarEnabled.newValue;
    hasToolbarChanges = true;
  }
  if (changes.affoToolbarWidth) {
    toolbarOptionsChanged.affoToolbarWidth = changes.affoToolbarWidth.newValue;
    hasToolbarChanges = true;
  }
  if (changes.affoToolbarHeight) {
    toolbarOptionsChanged.affoToolbarHeight = changes.affoToolbarHeight.newValue;
    hasToolbarChanges = true;
  }
  if (changes.affoToolbarPosition) {
    toolbarOptionsChanged.affoToolbarPosition = changes.affoToolbarPosition.newValue;
    hasToolbarChanges = true;
  }
  if (changes.affoToolbarTransparency) {
    toolbarOptionsChanged.affoToolbarTransparency = changes.affoToolbarTransparency.newValue;
    hasToolbarChanges = true;
  }
  if (changes.affoToolbarGap) {
    toolbarOptionsChanged.affoToolbarGap = changes.affoToolbarGap.newValue;
    hasToolbarChanges = true;
  }

  if (hasToolbarChanges) {
    affoDebugLog('[AFFO Background] Toolbar options changed, notifying content scripts:', toolbarOptionsChanged);

    try {
      // Get all tabs and send message to content scripts
      const tabs = await browser.tabs.query({});
      for (const tab of tabs) {
        try {
          await browser.tabs.sendMessage(tab.id, {
            type: 'toolbarOptionsChanged',
            options: toolbarOptionsChanged
          });
        } catch (e) {
          // Ignore errors for tabs that don't have content scripts
        }
      }
    } catch (e) {
      affoDebugWarn('[AFFO Background] Error notifying content scripts of toolbar changes:', e);
    }
  }
});
