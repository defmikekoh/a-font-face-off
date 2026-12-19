/* global AFFOMessaging, AFFOFontFaceUtils, AFFOFontSwapUtils */
// Content script: persisted font loading/application, cleanup, and storage monitoring.
// Popup applies user-origin CSS after coordinating readiness with this script.

(async function () {
  // Start as soon as head/body exist unless this hostname opts into waiting
  // until parsing finishes. Wait For It takes precedence over automatic apply.
  // Install the page guard before hydration, even when font application waits for parsing.
  if (location.hostname === 'www.thedeepview.com' && location.pathname?.startsWith('/articles/')) {
    globalThis.AFFOStartup.read().then(data => {
      if (document.readyState === 'complete' || !globalThis.AFFOScopeUtils.getEntry(data.affoApplyMap, location)?.lineChange?.length) return;
      const script = document.createElement('script');
      script.src = browser.runtime.getURL('page-deepview-scroll.js');
      script.setAttribute('data-affo-guard', '');
      script.onload = script.onerror = () => script.remove();
      document.documentElement.appendChild(script);
    });
  }
  var [startupSettings] = await Promise.all([
    globalThis.AFFOStartup.read(), globalThis.AFFOStartup.readFonts()
  ]);
  var applyAfterParsingDomains = Array.isArray(startupSettings.affoApplyAfterParsingDomains)
    ? startupSettings.affoApplyAfterParsingDomains : [];
  var startBeforeParsing = !applyAfterParsingDomains.includes(location.hostname) &&
    !(startupSettings.affoWaitForItDomains || []).includes(location.hostname);
  await new Promise(function (resolve) {
    var observer;
    function ready() {
      if (!document.body || !document.head || (!startBeforeParsing && document.readyState === 'loading')) return;
      if (observer) observer.disconnect();
      document.removeEventListener('readystatechange', ready);
      resolve();
    }
    observer = new MutationObserver(ready);
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener('readystatechange', ready);
    ready();
  });

  var _isSubstack = null;
  startupSettings = await globalThis.AFFOStartup.take(getIsSubstack);
  var reinjected = globalThis.affoContentStarted;
  globalThis.affoContentStarted = true;

  // Helper functions for font loading
  var fontFaceOnlyDomains = ['x.com']; // Will be loaded from storage
  var inlineApplyDomains = []; // Will be loaded from storage
  var currentOrigin = location.hostname;
  var activePathScope = currentOrigin;
  var pathScopeGeneration = 0;

  // Dev-mode logging: build step sets AFFO_DEBUG = false for production
  var AFFO_DEBUG = true;
  var CONTENT_MESSAGING_UNAVAILABLE_MESSAGE = 'Extension messaging is unavailable. Reload the page and try again.';

  function debugLog() {
    if (AFFO_DEBUG) console.log.apply(console, arguments);
  }
  function debugWarn() {
    if (AFFO_DEBUG) console.warn.apply(console, arguments);
  }
  function elementLog() { debugLog.apply(null, arguments); }
  function getAffoNow() {
    try {
      if (typeof performance !== 'undefined' && performance.now) {
        return performance.now();
      }
    } catch (_) { }
    return Date.now();
  }
  function formatAffoMs(ms) {
    return Number(ms || 0).toFixed(1) + 'ms';
  }
  function createAffoTimer(label) {
    if (!AFFO_DEBUG) {
      return {
        mark: function () { },
        end: function () { },
        elapsed: function () { return 0; }
      };
    }
    var start = getAffoNow();
    var last = start;
    return {
      mark: function (step, extra) {
        if (!AFFO_DEBUG) return;
        var now = getAffoNow();
        debugLog('[AFFO Content] Timing ' + label + ' ' + step + ': +' +
          formatAffoMs(now - last) + ' (' + formatAffoMs(now - start) + ' total)' +
          (extra ? ' ' + extra : ''));
        last = now;
      },
      end: function (extra) {
        if (!AFFO_DEBUG) return;
        var now = getAffoNow();
        debugLog('[AFFO Content] Timing ' + label + ' done: ' +
          formatAffoMs(now - start) + (extra ? ' ' + extra : ''));
        last = now;
      },
      elapsed: function () {
        return getAffoNow() - start;
      }
    };
  }
  function sendBackgroundMessage(message, options) {
    return AFFOMessaging.sendRuntimeMessage(browser, message, Object.assign({
      retryMs: 1500,
      retryDelayMs: 100,
      noReceiverMessage: CONTENT_MESSAGING_UNAVAILABLE_MESSAGE
    }, options || {}));
  }

  // Shared inline-apply infrastructure — single observer + single polling timer for all font types
  var inlineRecoveryPromise = null;
  var inlineRecoveryFullRequested = false;
  var pendingTmiProtectionBatch = null;
  var inlineWorkQueue = [];
  var pendingInlineWorkChunk = null;
  var inlineWorkChannel = null;
  var inlineWorkChunkSequence = 0;
  var inlineCssValues = new Map();
  var inlineCssParser = null;
  var inlineConfigs = {}; // fontType → { cssPropsObject, inlineEffectiveWeight, expiresAt }
  var sharedInlineTimers = []; // shared timer IDs (monitoring interval, switch timer, etc.)
  var sharedInlineCleanupTimer = null; // final teardown timer for inline observer/config lifecycle
  var sharedInlinePollingStartedAt = 0;
  var inlinePollingVisibilityHookInstalled = false;
  var sharedInlineLastActivityAt = 0; // last apply or meaningful content addition
  var inlineObserverWanted = false; // true while the inline consumer wants the shared DOM observer (reset after the inline monitoring window ends)
  var observedTmiCssTypes = {}; // fontType → true for non-inline TMI types needing re-walk on DOM mutations
  var fontSizeScaleConfigs = {}; // fontType → font config with fontSizeScale
  // Unified DOM-mutation observer shared by all mutation-driven consumers
  // (inline apply, non-inline TMI CSS marking, font-size scaling). Replaces the
  // three independent full-document subtree observers that previously each
  // re-processed every mutation batch.
  var sharedDomObserver = null;
  var sharedDomDebounceTimer = null;
  var pendingMeaningfulRoots = new Set();
  var dynamicMutationJob = null; // serializes yielded subtree scans and queued mutation batches
  var textLayerOrder;
  var panelStyles = new WeakMap(); // owned style node → live sheet, applied config and current rules
  var styleOrderChaserObserver = null; // keeps AFFO styles last for normal declarations
  var styleOrderChaserMoving = false;
  var lastReappliedEntry = null; // resolved configs from the most recent page apply
  // Native Substack Roulette intentionally applies only its reading-text pair.
  var SUBSTACK_ROULETTE_CSS_TARGETS = ['serif', 'sans'];

  // Inline observer thresholds: only reapply on meaningful content additions
  var INLINE_REAPPLY_DEBOUNCE_MS = 250;
  var INLINE_POLLING_QUIET_STOP_MS = 45000;
  var INLINE_POLLING_TOTAL_MS = 180000;
  var INLINE_MEANINGFUL_MIN_TEXT = 10;
  var INLINE_MEANINGFUL_MIN_CHILDREN = 1;
  var INLINE_MEANINGFUL_IGNORE_TAGS = {
    SCRIPT: true,
    STYLE: true,
    LINK: true,
    META: true,
    NOSCRIPT: true,
    TEMPLATE: true
  };
  var INTERACTIVE_SUBTREE_ROOT_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  // TMI should not restyle fixed page chrome such as signup overlays, banners,
  // and other controls that sites do not consistently expose as ARIA dialogs.
  // Replaced for each walk so computed-position results cannot become stale
  // across delayed rechecks or dynamically inserted content.
  var fixedPositionUiCache = new WeakMap();
  var DUPLICATE_ENTRY_REAPPLY_SUPPRESS_MS = 1000;
  var lastEntryReapplySignature = '';
  var lastEntryReapplyStartedAt = 0;

  function getEntryReapplySignature(entry) {
    try {
      return JSON.stringify(entry || {});
    } catch (_) {
      return '';
    }
  }

  function shouldSkipDuplicateEntryReapply(entry, source) {
    var signature = getEntryReapplySignature(entry);
    if (!signature) return false;

    var now = Date.now();
    if (lastReappliedEntry && signature === lastEntryReapplySignature &&
      now - lastEntryReapplyStartedAt < DUPLICATE_ENTRY_REAPPLY_SUPPRESS_MS) {
      debugLog(`[AFFO Content] Skipping duplicate ${source || 'entry'} reapply within ${DUPLICATE_ENTRY_REAPPLY_SUPPRESS_MS}ms`);
      return true;
    }

    lastEntryReapplySignature = signature;
    lastEntryReapplyStartedAt = now;
    return false;
  }

  function hasMeaningfulFontConfig(fontConfig) {
    return AFFOContentSroulette.hasMeaningfulFontConfig(fontConfig);
  }

  function hasSrouletteIntent(entry) {
    return AFFOSroulette.hasIntent(entry);
  }

  function materializeSrouletteEntry(entry, data) {
    return AFFOContentSroulette.materializeEntry(entry, data, {
      log: debugLog
    });
  }

  function isResolvedSrouletteCssTarget(entry, target) {
    return AFFOContentSroulette.isResolvedCssTarget(entry, target);
  }

  function requestSrouletteCssRemoval(targets) {
    AFFOContentSroulette.requestCssRemoval(targets);
  }

  function requestSrouletteCssInsert(target, css) {
    AFFOContentSroulette.requestCssInsert(target, css, { log: debugLog });
  }

  function syncSrouletteCssTrackingForEntry(entry) {
    AFFOContentSroulette.syncCssTrackingForEntry(entry);
  }

  function shouldSkipDimmingForLinkColor(node) {
    return AFFOContentSroulette.shouldSkipDimmingForLinkColor(node);
  }

  function resolveSrouletteEntry(entry, data) {
    return AFFOContentSroulette.resolveEntry(entry, data, {
      log: debugLog
    });
  }

  function getObservedTmiCssTypes() {
    return ['serif', 'sans', 'mono'].filter(function (ft) { return !!observedTmiCssTypes[ft]; });
  }

  function clearObservedTmiCssTypes() {
    observedTmiCssTypes = {};
  }

  function refreshSharedTmiCssObserver() {
    if (getObservedTmiCssTypes().length > 0) {
      ensureSharedTmiCssObserver();
    } else {
      cleanupSharedTmiCssObserver();
    }
  }

  function syncObservedTmiCssTypesFromEntry(entry) {
    if (shouldUseInlineApply()) {
      clearObservedTmiCssTypes();
      refreshSharedTmiCssObserver();
      return;
    }
    ['serif', 'sans', 'mono'].forEach(function (ft) {
      if (entry && hasMeaningfulFontConfig(entry[ft])) {
        observedTmiCssTypes[ft] = true;
      } else {
        delete observedTmiCssTypes[ft];
      }
    });
    refreshSharedTmiCssObserver();
  }

  function resetWalkerForTypes(fontTypes) {
    fontTypes.forEach(function (ft) {
      elementWalkerCompleted[ft] = false;
      elementWalkerRechecksScheduled[ft] = false;
      delete elementWalkerInFlight[ft];
    });
  }

  function rewalkTmiTypes(fontTypes, afterWalk) {
    if (!fontTypes || fontTypes.length === 0) return;
    resetWalkerForTypes(fontTypes);
    runElementWalkerAll(fontTypes).then(function () {
      if (afterWalk) afterWalk();
    }).catch(function () {
      if (afterWalk) afterWalk();
    });
  }

  // Idempotent SPA hook infrastructure — installed once, routes to registered handlers
  var spaHooksInstalled = false;
  var spaNavigationHandlers = [];
  var focusHooksInstalled = false;
  var focusHandlers = [];

  function registerSpaHandler(fn) {
    installSpaHooks();
    if (spaNavigationHandlers.indexOf(fn) === -1) {
      spaNavigationHandlers.push(fn);
    }
  }

  function installSpaHooks() {
    if (spaHooksInstalled) return;
    spaHooksInstalled = true;

    function onSpaNavigation() {
      spaNavigationHandlers.forEach(function (fn) {
        try { fn(); } catch (_) { }
      });
    }

    try {
      var _origPush = history.pushState;
      history.pushState = function () {
        var r = _origPush.apply(this, arguments);
        try { setTimeout(onSpaNavigation, 100); } catch (_) { }
        return r;
      };
    } catch (_) { }

    try {
      var _origReplace = history.replaceState;
      history.replaceState = function () {
        var r = _origReplace.apply(this, arguments);
        try { setTimeout(onSpaNavigation, 100); } catch (_) { }
        return r;
      };
    } catch (_) { }

    try {
      window.addEventListener('popstate', function () {
        try { setTimeout(onSpaNavigation, 100); } catch (_) { }
      }, true);
    } catch (_) { }
  }

  function registerFocusHandler(fn) {
    if (focusHandlers.indexOf(fn) === -1) {
      focusHandlers.push(fn);
    }
    if (focusHooksInstalled) return;
    focusHooksInstalled = true;

    try {
      window.addEventListener('focus', function (event) {
        // Capturing focus also sees every input and link inside the feed.
        if (isXCom && event.target !== window) return;
        focusHandlers.forEach(function (h) { try { h(); } catch (_) { } });
      }, true);
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) {
          focusHandlers.forEach(function (h) { try { h(); } catch (_) { } });
        }
      }, true);
    } catch (_) { }
  }

  // Known serif/sans font families for element walker classification
  var knownSerifFonts = new Set(['pt serif', 'mencken-std', 'georgia', 'times', 'times new roman', 'merriweather', 'garamond', 'charter', 'spectral', 'lora', 'abril']);
  var knownSansFonts = new Set([
    'arial',
    'helvetica',
    'helvetica neue',
    'inter',
    'roboto',
    'open sans',
    'lato',
    'noto sans',
    'source sans pro',
    'system-ui',
    '-apple-system',
    'segoe ui',
    'ui-sans-serif'
  ]);

  // Load user-defined serif/sans/preserved lists from storage
  var preservedFonts = new Set();
  if (Array.isArray(startupSettings.affoKnownSerif)) {
    // Merge user-defined fonts with hardcoded defaults (don't replace)
    startupSettings.affoKnownSerif.forEach(function (s) { knownSerifFonts.add(String(s || '').toLowerCase().trim()); });
  }
  if (Array.isArray(startupSettings.affoKnownSans)) {
    startupSettings.affoKnownSans.forEach(function (s) { knownSansFonts.add(String(s || '').toLowerCase().trim()); });
  }
  if (Array.isArray(startupSettings.affoPreservedFonts)) {
    preservedFonts = new Set(startupSettings.affoPreservedFonts.map(function (s) { return String(s || '').toLowerCase().trim(); }));
  }

  // Load FontFace-only domains, inline apply domains, wait-for-it
  // domains, and ignore-comments domains from storage.
  var waitForItDomains = [];
  var ignoreCommentsDomains = [];
  var substackRouletteBeigeDisabledDomains = [];
  var pendingSubstackRoulette = null;
  var substackRouletteActive = false;
  var substackRouletteEnabled = startupSettings.affoSubstackRoulette !== false;
  var substackRouletteLineChangeEnabled = startupSettings.affoSubstackRouletteLineChangeEnabled !== false;
  var substackRouletteLineChangeRules = startupSettings.affoSubstackRouletteLineChangeRules;
  const defaultSubstackRules = [
    { source: 'Spectral', target: 'Sroulette Serif' },
    { source: 'Roboto Slab', target: 'Sroulette Serif' },
    { source: 'SF Pro Display', target: 'Sroulette Sans' }
  ];
  var pendingDimmingTimer = null;
  var dimmingGeneration = 0;
  if (Array.isArray(startupSettings.affoFontFaceOnlyDomains)) {
    fontFaceOnlyDomains = startupSettings.affoFontFaceOnlyDomains;
  }
  if (Array.isArray(startupSettings.affoInlineApplyDomains)) {
    inlineApplyDomains = startupSettings.affoInlineApplyDomains;
  }
  if (Array.isArray(startupSettings.affoWaitForItDomains)) {
    waitForItDomains = startupSettings.affoWaitForItDomains;
  }
  if (Array.isArray(startupSettings.affoIgnoreCommentsDomains)) {
    ignoreCommentsDomains = startupSettings.affoIgnoreCommentsDomains;
  }
  if (Array.isArray(startupSettings.affoSubstackRouletteBeigeDisabledDomains)) {
    substackRouletteBeigeDisabledDomains = startupSettings.affoSubstackRouletteBeigeDisabledDomains;
  }
  var localFontNames = normalizeLocalFontsValue(startupSettings.affoLocalFonts || []);

  function shouldUseFontFaceOnly() {
    return fontFaceOnlyDomains.includes(currentOrigin);
  }

  function shouldUseInlineApply() {
    return inlineApplyDomains.includes(currentOrigin);
  }

  function shouldIgnoreComments() {
    return ignoreCommentsDomains.includes(currentOrigin);
  }

  function getCommentExcludeSelector() {
    return shouldIgnoreComments() ? ':not(.comments-page):not(.comments-page *)' : '';
  }

  function getPostHeaderExcludeSelector() {
    return ':not(.post-header):not(.post-header *)';
  }

  var ARTICLE_DECK_HINTS = ['summary', 'subtitle', 'dek', 'deck', 'standfirst', 'subheadline', 'excerpt'];
  var ARTICLE_DECK_ATTRS = ['id', 'class', 'data-testid', 'itemprop', 'name'];
  var ARTICLE_DECK_STRUCTURAL_SELECTORS = ['#fullBleedHeaderContent header p'];

  var ARTICLE_DECK_SELECTOR = buildArticleDeckSelector();

  function buildArticleDeckSelector() {
    var hintSelectors = [];
    ARTICLE_DECK_ATTRS.forEach(function (attr) {
      ARTICLE_DECK_HINTS.forEach(function (hint) {
        hintSelectors.push('[' + attr + '*="' + hint + '" i]');
      });
    });
    // Firefox can reject non-header nodes before testing the 35 attribute hints.
    var hintedDeckSelector = ':is(article header :is(p, div)):is(' + hintSelectors.join(', ') + ')';
    return ':is(' + [hintedDeckSelector].concat(ARTICLE_DECK_STRUCTURAL_SELECTORS).join(', ') + ')';
  }

  function getArticleDeckExcludeSelector() {
    var selector = ARTICLE_DECK_SELECTOR;
    return ':not(' + selector + '):not(' + selector + ' *)';
  }

  var DROP_CAP_MATCH_SELECTOR = [
    '[style*="var(--drop-cap" i]',
    '[style*="initial-letter" i]',
    '[class~="drop-cap" i]',
    '[class~="dropcap" i]',
    '[class~="drop_cap" i]',
    '[data-drop-cap]',
    '[data-dropcap]',
    '[data-testid*="drop-cap" i]',
    '[data-testid*="dropcap" i]'
  ].join(', ');
  var DROP_CAP_TEXT_HOST_SELECTOR = ':is(p, li, blockquote)';
  // Some publishers put data-dropcap on the entire story-body wrapper rather
  // than on the decorative initial itself. Two direct prose siblings are a
  // strong signal that the matched node is a content container, while a
  // dedicated drop-cap wrapper (including one around a single paragraph)
  // stays protected.
  var DROP_CAP_LAYOUT_CONTAINER_SELECTOR = ':is([data-drop-cap], [data-dropcap]):has(> :is(p, li, blockquote) ~ :is(p, li, blockquote))';
  var PROTECTED_DROP_CAP_SELECTOR = ':is(' + DROP_CAP_MATCH_SELECTOR + '):not(' + DROP_CAP_TEXT_HOST_SELECTOR + '):not(' + DROP_CAP_LAYOUT_CONTAINER_SELECTOR + ')';
  var DROP_CAP_EXCLUDE = ':not(' + PROTECTED_DROP_CAP_SELECTOR + '):not(' + PROTECTED_DROP_CAP_SELECTOR + ' *)';
  var HEADING_SELECTOR = ':is(h1, h2, h3, h4, h5, h6)';
  var HEADING_TREE_EXCLUDE = ':not(' + HEADING_SELECTOR + '):not(' + HEADING_SELECTOR + ' *)';

  function appendDropCapExclude(selector) {
    return selector + DROP_CAP_EXCLUDE + AFFO_SPECIAL_EXCLUDE + HEADING_TREE_EXCLUDE;
  }

  function joinDropCapExcludedSelectors(selectors) {
    return selectors.map(appendDropCapExclude).join(', ');
  }

  function appendTmiTextExclude(selector) {
    return selector + HEADING_TREE_EXCLUDE + AFFO_SPECIAL_EXCLUDE + getArticleDeckExcludeSelector() + DROP_CAP_EXCLUDE;
  }

  function joinTmiTextExcludedSelectors(selectors) {
    return selectors.map(appendTmiTextExclude).join(', ');
  }

  function isDropCapElement(element) {
    try {
      return !!(element && element.matches && element.matches(PROTECTED_DROP_CAP_SELECTOR));
    } catch (_) {
      return false;
    }
  }

  function isInsideDropCap(element) {
    try {
      return !!(element && element.closest && element.closest(PROTECTED_DROP_CAP_SELECTOR));
    } catch (_) {
      return false;
    }
  }

  function looksLikeArticleDeckNode(element) {
    if (!element || !element.tagName) return false;
    var tagName = element.tagName.toLowerCase();
    if (tagName !== 'p' && tagName !== 'div') return false;

    var haystack = ARTICLE_DECK_ATTRS.map(function (attr) {
      return element.getAttribute ? element.getAttribute(attr) : '';
    }).join(' ').toLowerCase();
    if (!haystack) return false;

    var hasDeckHint = ARTICLE_DECK_HINTS.some(function (hint) {
      return haystack.indexOf(hint) !== -1;
    });
    if (!hasDeckHint) return false;

    if (tagName === 'div') {
      var nestedBlocks = element.querySelectorAll ? element.querySelectorAll('p, li, blockquote, ul, ol').length : 0;
      if (nestedBlocks > 1) return false;
    }

    return true;
  }

  function isInsideArticleDeck(element) {
    if (!element || !element.closest) return false;
    try {
      if (element.closest(ARTICLE_DECK_SELECTOR)) return true;
    } catch (_) { }

    var header = element.closest('article header');
    if (!header) return false;

    var current = element;
    while (current && current.nodeType === 1 && current !== header) {
      if (looksLikeArticleDeckNode(current)) return true;
      current = current.parentElement;
    }
    return false;
  }

  // --- Substack detection (lazy-cached) ---
  function getIsSubstack() {
    if (_isSubstack !== null) return _isSubstack;
    _isSubstack = false;
    try {
      _isSubstack = AFFOSiteDetection.isSubstackDocument(document, location, window);
    } catch (_) { }
    return _isSubstack;
  }

  function resolveLineChange(map) {
    const scope = globalThis.AFFOScopeUtils.resolveKey(map, location);
    const entry = map[scope];
    if (entry) {
      return {
        scope, ruleSource: entry.lineChange?.length ? 'saved' : 'none',
        rules: entry.lineChange || [],
        clearHighlight: !!(entry.body || entry.serif || entry.sans || entry.mono || entry.sroulette)
      };
    }
    if (!getIsSubstack() || !substackRouletteEnabled || !substackRouletteLineChangeEnabled) {
      return { scope, ruleSource: 'none', rules: [] };
    }
    const pairs = Array.isArray(substackRouletteLineChangeRules) ? substackRouletteLineChangeRules : defaultSubstackRules;
    const rules = pairs.map(rule => {
      const name = String(rule.target || '').trim();
      const pool = AFFOSroulette.POOL_LIST.find(id => AFFOSroulette.getPoolLabel(id).toLowerCase() === name.toLowerCase());
      return {
        source: String(rule.source || '').trim(),
        target: pool ? { kind: 'sroulette', pool } : { fontName: name }
      };
    }).filter(rule => rule.source && (rule.target.fontName || rule.target.pool));
    return { scope, ruleSource: 'substack', rules };
  }

  function configureActiveLineChange(map, refreshPools = false) {
    globalThis.AFFOLineChange.configure(resolveLineChange(map), refreshPools);
  }

  // Substack interrupts reading with email signup welcome and subscribe modals.
  // Dismiss only those prompts through their own close controls, leaving other
  // dialogs and inline subscribe forms untouched.
  function getSubstackSignupModalCloseButton() {
    var welcomeClose = document.querySelector('[data-testid="close-welcome-modal"]');
    if (welcomeClose) return welcomeClose;
    var subscribeDialog = document.querySelector('[role="dialog"][aria-label="Subscribe modal"]');
    if (!subscribeDialog) return null;
    return subscribeDialog.querySelector('button[aria-label="close"], button[title="Close"]');
  }

  function closeSubstackSignupModal() {
    if (!getIsSubstack()) return;
    var closeButton = getSubstackSignupModalCloseButton();
    if (!closeButton || closeButton.disabled || !closeButton.isConnected) return;
    try {
      closeButton.click();
    } catch (_) { }
  }

  function observeSubstackSignupModal() {
    if (!getIsSubstack() || !window.MutationObserver || !document.documentElement) return;
    var maxWaitMs = 120000;
    var timeoutId = null;
    var observer = new MutationObserver(function () {
      var closeButton = getSubstackSignupModalCloseButton();
      if (!closeButton || closeButton.disabled || !closeButton.isConnected) return;
      observer.disconnect();
      clearTimeout(timeoutId);
      try {
        closeButton.click();
      } catch (_) { }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    timeoutId = setTimeout(function () {
      observer.disconnect();
    }, maxWaitMs);
    closeSubstackSignupModal();
  }

  if (document.head && document.body) observeSubstackSignupModal();

  var SUBSTACK_ROULETTE_TARGET_TEXT_BRIGHTNESS = 54.8; // #363737
  var SUBSTACK_ROULETTE_BEIGE_STYLE_ID = 'a-font-face-off-style-substack-roulette-beige';
  var SUBSTACK_ROULETTE_DIMMING_STYLE_ID = 'a-font-face-off-style-substack-roulette-dimming';
  var SUBSTACK_ROULETTE_LAYOUT_STYLE_ID = 'a-font-face-off-style-substack-roulette-layout';

  function getSubstackRouletteDimmingCss() {
    return [
      '[data-affo-substack-dim] { filter: brightness(var(--affo-substack-dim-brightness)) !important; }',
      'p[data-affo-substack-dim], li[data-affo-substack-dim], blockquote[data-affo-substack-dim] { background: transparent !important; background-color: transparent !important; }',
      'html body article.post .body.markup [data-affo-substack-dim], html body .available-content .body.markup [data-affo-substack-dim] { background: transparent !important; background-color: transparent !important; }',
      'html body article.post .body.markup blockquote[data-affo-substack-dim], html body article.post .body.markup blockquote [data-affo-substack-dim], html body .available-content .body.markup blockquote[data-affo-substack-dim], html body .available-content .body.markup blockquote [data-affo-substack-dim] { background: transparent !important; background-color: transparent !important; }'
    ].join('\n');
  }

  function getSubstackRouletteBeigeCss() {
    return [
      ':root { color-scheme: light !important; --affo-substack-beige: #fff8dc !important; --affo-substack-beige-muted: #eee8cd !important; }',
      'html, body, .single-post-container, .topbar-content, .available-content, .available-content .body.markup, article.post, article.post .body.markup { background: var(--affo-substack-beige) !important; background-color: var(--affo-substack-beige) !important; }',
      '.available-content .body.markup p, .available-content .body.markup li, article.post .body.markup p, article.post .body.markup li { background: var(--affo-substack-beige) !important; background-color: var(--affo-substack-beige) !important; }',
      '.available-content .body.markup blockquote, .available-content .body.markup blockquote p, article.post .body.markup blockquote, article.post .body.markup blockquote p { background: var(--affo-substack-beige) !important; background-color: var(--affo-substack-beige) !important; }',
      '.available-content .body.markup pre, .available-content .body.markup code, article.post .body.markup pre, article.post .body.markup code { background: var(--affo-substack-beige-muted) !important; background-color: var(--affo-substack-beige-muted) !important; }'
    ].join('\n');
  }

  function isSubstackRouletteBeigeDisabled() {
    return substackRouletteBeigeDisabledDomains.indexOf(currentOrigin) !== -1 || isEInkDisplay();
  }

  function isEInkDisplay() {
    // BOOX and Daylight expose their device name in some browser user agents.
    // The monochrome media feature also catches other monochrome e-ink readers
    // without tying this behavior to a particular manufacturer.
    var userAgent = String(navigator.userAgent || '');
    if (/\b(?:boox|daylight)\b/i.test(userAgent)) return true;
    try {
      return !!(window.matchMedia && window.matchMedia('(monochrome)').matches);
    } catch (_) {
      return false;
    }
  }

  function removeSubstackRouletteBeige() {
    try {
      var existing = document.getElementById(SUBSTACK_ROULETTE_BEIGE_STYLE_ID);
      if (existing) existing.remove();
    } catch (_) { }
    maybeStopStyleOrderChaser();
  }

  function applySubstackRouletteBeige() {
    if (isSubstackRouletteBeigeDisabled()) {
      removeSubstackRouletteBeige();
      return;
    }
    if (!document.head) return;
    try {
      var existing = document.getElementById(SUBSTACK_ROULETTE_BEIGE_STYLE_ID);
      if (existing) existing.remove();
      var styleEl = document.createElement('style');
      styleEl.id = SUBSTACK_ROULETTE_BEIGE_STYLE_ID;
      styleEl.textContent = getSubstackRouletteBeigeCss();
      document.head.appendChild(styleEl);
      ensureStyleOrderChaser();
    } catch (_) { }
  }

  function getSubstackRouletteLayoutCss() {
    return [
      '.post-ufi, .post-ufi > * { flex-wrap: wrap !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box !important; }',
      '.post-ufi:not(.style-compressed) { gap: 8px !important; }'
    ].join('\n');
  }

  function removeSubstackRouletteLayout() {
    try {
      var existing = document.getElementById(SUBSTACK_ROULETTE_LAYOUT_STYLE_ID);
      if (existing) existing.remove();
    } catch (_) { }
    maybeStopStyleOrderChaser();
  }

  function applySubstackRouletteLayout() {
    if (!document.head) return;
    try {
      var existing = document.getElementById(SUBSTACK_ROULETTE_LAYOUT_STYLE_ID);
      if (existing) existing.remove();
      var styleEl = document.createElement('style');
      styleEl.id = SUBSTACK_ROULETTE_LAYOUT_STYLE_ID;
      styleEl.textContent = getSubstackRouletteLayoutCss();
      document.head.appendChild(styleEl);
      ensureStyleOrderChaser();
    } catch (_) { }
  }

  function syncSubstackRouletteBeige() {
    if (isSubstackRouletteBeigeDisabled()) {
      removeSubstackRouletteBeige();
    } else {
      applySubstackRouletteBeige();
    }
  }

  function getRgbArray(colorStr) {
    var matches = String(colorStr || '').match(/\d\.\d+|\d+/g);
    if (!matches || matches.length < 3) return null;
    return matches.slice(0, 4).map(function (part) { return Number(part); });
  }

  function calcColorBrightness(rgba) {
    if (!rgba || rgba.length < 3) return null;
    return +(rgba[0] * 0.2126 + rgba[1] * 0.7152 + rgba[2] * 0.0722).toFixed(1);
  }

  function calcEffectiveColorBrightness(rgba, bgBrightness) {
    var fgBrightness = calcColorBrightness(rgba);
    if (fgBrightness === null) return null;
    var alpha = rgba && rgba.length > 3 && isFinite(rgba[3]) ? rgba[3] : 1;
    if (alpha <= 0) return null;
    if (alpha >= 1 || !isFinite(bgBrightness)) return fgBrightness;
    return +(fgBrightness * alpha + bgBrightness * (1 - alpha)).toFixed(1);
  }

  function calcColorfulness(rgba) {
    if (!rgba || rgba.length < 3) return 0;
    return Math.abs(rgba[0] - rgba[1]) + Math.abs(rgba[1] - rgba[2]);
  }

  function elementHasOwnText(node) {
    if (!node || !node.childNodes) return false;
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (child && child.nodeType === 3 && /\S/.test(child.nodeValue || '')) return true;
    }
    return false;
  }

  function directTextHasMinNonWhitespace(node, minChars) {
    if (!node || !node.childNodes) return false;
    var needed = Math.max(1, minChars || 1);
    var count = 0;

    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (!child || child.nodeType !== 3) continue;
      var text = child.nodeValue || '';
      for (var j = 0; j < text.length; j++) {
        if (/\S/.test(text.charAt(j))) {
          count++;
          if (count >= needed) return true;
        }
      }
    }

    return false;
  }

  function elementMatchesSelector(node, selector) {
    if (!node || node.nodeType !== 1 || !node.matches) return false;
    try {
      return node.matches(selector);
    } catch (_) {
      return false;
    }
  }

  function closestElementForNode(node) {
    if (!node) return null;
    if (node.nodeType === 1) return node;
    return node.parentElement || null;
  }

  function isInteractiveSubtreeRoot(node) {
    return elementMatchesSelector(node, INTERACTIVE_SUBTREE_ROOT_SELECTOR);
  }

  function isInsideInteractiveSubtree(node) {
    var element = closestElementForNode(node);
    if (!element || !element.closest) return false;
    try {
      return !!element.closest(INTERACTIVE_SUBTREE_ROOT_SELECTOR);
    } catch (_) {
      return false;
    }
  }

  // Article footers can contain reading content such as comment threads.
  // Continue pruning page-level footers, while letting the walker descend
  // through an article footer to classify its eligible prose descendants.
  var SUBSTACK_BUTTON_EXCLUDE_SELECTOR = 'p.button-wrapper[data-attrs*="Share"], p.button-wrapper[data-attrs*="action=share"], p.button-wrapper[data-attrs*="Give a gift subscription"], p.button-wrapper[data-attrs*="gift=true"]';
  var TMI_PRUNED_SUBTREE_SELECTOR = 'nav, footer:not(article footer), aside, form, button, [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"], .no-affo, [data-affo-guard], .post-header, .main-menu, [class*="topBar"], ' + SUBSTACK_BUTTON_EXCLUDE_SELECTOR + ', ' + AFFO_SPECIAL_TEXT;
  var TMI_CHATGPT_PRUNED_SUBTREE_SELECTOR = TMI_PRUNED_SUBTREE_SELECTOR.replace('footer:not(article footer)', 'footer');

  function getTmiPrunedSubtreeSelector() {
    // Preserve ChatGPT's original broad footer pruning in its hot walker path.
    return isChatGpt ? TMI_CHATGPT_PRUNED_SUBTREE_SELECTOR + ', ' + CHATGPT_UI_SELECTOR : TMI_PRUNED_SUBTREE_SELECTOR;
  }

  // Only defer work when the shared observer can catch a reveal. A popup
  // preflight can run before storage has activated any mutation consumers.
  var deferredTmiRoots = new WeakSet();

  function deferCollapsedTmiNode(node) {
    if (!sharedDomObserver) return false;
    var parent = node.parentElement;
    if (parent && parent.tagName === 'DETAILS' && !parent.open && !node.matches('summary:first-of-type')) {
      deferredTmiRoots.add(parent);
      return true;
    }
    if (!node.hasAttribute('hidden')) return false;
    // Pages can override hidden in CSS. until-found can still have a box.
    var style = window.getComputedStyle(node);
    if (style.display !== 'none' && style.contentVisibility !== 'hidden') return false;
    deferredTmiRoots.add(node);
    return true;
  }

  function insideCollapsedTmiRoot(node) {
    for (var el = node; el; el = el.parentElement) {
      if (deferCollapsedTmiNode(el)) return true;
    }
    return false;
  }

  function isTmiPrunedSubtreeRoot(node) {
    return isInteractiveSubtreeRoot(node) ||
      elementMatchesSelector(node, getTmiPrunedSubtreeSelector()) ||
      isDropCapElement(node) || deferCollapsedTmiNode(node);
  }

  function isInsideTmiPrunedSubtree(node) {
    var element = closestElementForNode(node);
    if (!element || !element.closest) return false;
    try {
      return !!element.closest(INTERACTIVE_SUBTREE_ROOT_SELECTOR + ', ' + getTmiPrunedSubtreeSelector() + ', ' + PROTECTED_DROP_CAP_SELECTOR);
    } catch (_) {
      return false;
    }
  }

  function resetFixedPositionUiCache() {
    fixedPositionUiCache = new WeakMap();
  }

  function isInsideFixedPositionUi(element, computedStyle) {
    if (!element || element.nodeType !== 1) return false;

    var chain = [];
    var current = element;
    var isFixedUi = false;

    while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement) {
      if (fixedPositionUiCache.has(current)) {
        isFixedUi = fixedPositionUiCache.get(current);
        break;
      }

      var cs;
      try {
        cs = current === element && computedStyle ? computedStyle : window.getComputedStyle(current);
      } catch (_) {
        cs = null;
      }

      chain.push(current);
      if (cs && cs.position === 'fixed') {
        isFixedUi = true;
        break;
      }
      current = current.parentElement;
    }

    chain.forEach(function (node) {
      fixedPositionUiCache.set(node, isFixedUi);
    });
    return isFixedUi;
  }

  var BLOCK_TEXT_CONTAINER_TAGS = {
    P: true,
    LI: true,
    BLOCKQUOTE: true
  };

  var SEMANTIC_CODE_TEXT_TAGS = {
    CODE: true,
    PRE: true,
    KBD: true,
    SAMP: true,
    TT: true
  };

  var SIMPLE_INLINE_TEXT_TAGS = {
    A: true,
    ABBR: true,
    B: true,
    BDI: true,
    BDO: true,
    BR: true,
    CITE: true,
    DEL: true,
    DFN: true,
    EM: true,
    I: true,
    INS: true,
    MARK: true,
    Q: true,
    RP: true,
    RT: true,
    RUBY: true,
    S: true,
    SMALL: true,
    SPAN: true,
    STRONG: true,
    SUB: true,
    SUP: true,
    TIME: true,
    U: true,
    VAR: true,
    WBR: true
  };

  function elementHasSimpleInlineTextDescendant(node) {
    if (!node || !node.childNodes) return false;

    var hasText = false;
    function scan(current) {
      if (!current || !current.childNodes) return true;

      for (var i = 0; i < current.childNodes.length; i++) {
        var child = current.childNodes[i];
        if (!child) continue;
        if (child.nodeType === 3) {
          if (/\S/.test(child.nodeValue || '')) hasText = true;
          continue;
        }
        if (child.nodeType !== 1) continue;

        var childTag = String(child.tagName || '').toUpperCase();
        if (!SIMPLE_INLINE_TEXT_TAGS[childTag]) return false;
        if (!scan(child)) return false;
      }

      return true;
    }

    return scan(node) && hasText;
  }

  function elementOwnsTmiText(node) {
    if (elementHasOwnText(node)) return true;
    if (!node || !BLOCK_TEXT_CONTAINER_TAGS[String(node.tagName || '').toUpperCase()]) return false;
    return elementHasSimpleInlineTextDescendant(node);
  }

  function elementMayOwnTmiText(node) {
    if (!node || node.nodeType !== 1 || !node.firstChild) return false;

    var tagName = String(node.tagName || '').toUpperCase();
    if (INLINE_MEANINGFUL_IGNORE_TAGS[tagName] || tagName === 'SVG' || tagName === 'CANVAS') return false;
    if (elementHasOwnText(node)) return true;
    if (BLOCK_TEXT_CONTAINER_TAGS[tagName]) return true;
    if (SEMANTIC_CODE_TEXT_TAGS[tagName]) return true;
    return false;
  }

  function elementHasClass(node, className) {
    return !!(node && node.classList && node.classList.contains(className));
  }

  function getDirectSubstackPrimaryButtonLink(wrapper) {
    if (!wrapper || String(wrapper.tagName || '').toUpperCase() !== 'P') return null;
    if (!elementHasClass(wrapper, 'button-wrapper')) return null;

    for (var i = 0; i < wrapper.children.length; i++) {
      var child = wrapper.children[i];
      if (String(child.tagName || '').toUpperCase() !== 'A') continue;
      if (elementHasClass(child, 'button') && elementHasClass(child, 'primary')) return child;
    }

    return null;
  }

  function linkHasDirectSpanChild(link) {
    if (!link || !link.children) return false;
    for (var i = 0; i < link.children.length; i++) {
      if (String(link.children[i].tagName || '').toUpperCase() === 'SPAN') return true;
    }
    return false;
  }

  function isInsideDirectSpanChild(element, parent) {
    var current = element;
    while (current && current !== parent) {
      if (current.parentElement === parent) {
        return String(current.tagName || '').toUpperCase() === 'SPAN';
      }
      current = current.parentElement;
    }
    return false;
  }

  function isSubstackPrimaryButtonWrapperText(element) {
    if (!getIsSubstack() || !element || !element.closest) return false;

    var tagName = String(element.tagName || '').toUpperCase();
    if (tagName === 'P') {
      var directLink = getDirectSubstackPrimaryButtonLink(element);
      return !!(directLink && linkHasDirectSpanChild(directLink));
    }

    var wrapper = element.closest('p.button-wrapper');
    var link = getDirectSubstackPrimaryButtonLink(wrapper);
    if (!link || !linkHasDirectSpanChild(link) || !link.contains(element)) return false;
    if (element === link) return true;
    return isInsideDirectSpanChild(element, link);
  }

  function isSubstackShareOrGiftButton(element) {
    if (!getIsSubstack() || !element || !element.closest) return false;
    var wrapper = element.matches && element.matches('p.button-wrapper') ? element : element.closest('p.button-wrapper');
    if (!wrapper) return false;
    var attrs = String(wrapper.getAttribute('data-attrs') || '').toLowerCase();
    return attrs.indexOf('share') !== -1 || attrs.indexOf('action=share') !== -1 ||
      attrs.indexOf('give a gift subscription') !== -1 || attrs.indexOf('gift=true') !== -1;
  }

  function getLowerClassTokens(className) {
    var raw = typeof className === 'string' ? className : String(className || '');
    return raw.split(/\s+/).map(function (token) {
      return token.toLowerCase();
    }).filter(function (token) {
      return !!token;
    });
  }

  function isFontFamilyClassToken(token) {
    return /(?:^|:)font[-_]/.test(token || '');
  }

  function hasNonFontClassTokenMatch(className, pattern) {
    var tokens = getLowerClassTokens(className);
    for (var i = 0; i < tokens.length; i++) {
      if (isFontFamilyClassToken(tokens[i])) continue;
      if (pattern.test(tokens[i])) return true;
    }
    return false;
  }

  function getTmiFontHintClassText(className) {
    return getLowerClassTokens(className).filter(function (token) {
      // Tailwind-style variant tokens such as "scene:font-noto-sans" are only
      // active under their variant condition. Computed font-family below is the
      // authoritative signal for those conditional utilities.
      return token.indexOf(':') === -1;
    }).join(' ');
  }

  function isLikelyArticleBodyText(node) {
    if (!node || node.nodeType !== 1) return false;
    var tagName = String(node.tagName || '').toUpperCase();
    if (['A', 'BUTTON', 'LABEL', 'INPUT', 'TEXTAREA', 'SELECT', 'NAV', 'ASIDE', 'HEADER', 'FOOTER'].indexOf(tagName) !== -1) return false;
    var ownText = '';
    if (node.childNodes) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var child = node.childNodes[i];
        if (child && child.nodeType === 3) ownText += child.nodeValue || '';
      }
    }
    ownText = ownText.replace(/\s+/g, ' ').trim();
    var totalText = (node.textContent || '').replace(/\s+/g, ' ').trim();
    var isTextBlockTag = ['P', 'LI', 'BLOCKQUOTE'].indexOf(tagName) !== -1;
    if (!isTextBlockTag && ownText.length < 40) return false;
    if (totalText.length < 40) return false;
    try {
      if (!node.closest('article, main, [role="main"], .body, .post, .post-content, .markup, .available-content')) return false;
      var style = getComputedStyle(node);
      var fontSize = parseFloat(style.getPropertyValue('font-size'));
      if (isFinite(fontSize) && fontSize < 14) return false;
      var lineHeight = parseFloat(style.getPropertyValue('line-height'));
      if (isFinite(lineHeight) && lineHeight < 18) return false;
    } catch (_) { }
    return true;
  }

  function getAncestorBackgroundBrightness(node) {
    var parent = node;
    var transparent = 'rgba(0, 0, 0, 0)';
    while (parent) {
      try {
        if (parent.nodeType === 1) {
          var bg = getComputedStyle(parent).getPropertyValue('background-color');
          if (bg && bg !== transparent) {
            var rgba = getRgbArray(bg);
            var brightness = calcColorBrightness(rgba);
            if (brightness !== null) return brightness;
          }
        }
      } catch (_) { }
      parent = parent.parentNode;
    }
    return 236;
  }

  function clearSubstackRouletteDimMarkers() {
    document.querySelectorAll('[data-affo-substack-dim]').forEach(function (node) {
      node.removeAttribute('data-affo-substack-dim');
      if (node.style) node.style.removeProperty('--affo-substack-dim-brightness');
    });
  }

  function removeSubstackRouletteDimming() {
    clearSubstackRouletteDimMarkers();
    try {
      var existing = document.getElementById(SUBSTACK_ROULETTE_DIMMING_STYLE_ID);
      if (existing) existing.remove();
    } catch (_) { }
  }

  function removeSubstackRouletteEnhancements() {
    substackRouletteActive = false;
    clearTimeout(pendingDimmingTimer);
    pendingDimmingTimer = null;
    dimmingGeneration++;
    removeSubstackRouletteDimming();
    removeSubstackRouletteBeige();
    removeSubstackRouletteLayout();
  }

  function applySubstackRouletteDimming() {
    removeSubstackRouletteDimming();
    var candidates = document.querySelectorAll('[data-affo-font-type="serif"], [data-affo-font-type="sans"]');
    var markedCount = 0;
    candidates.forEach(function (node) {
      if (!node || node.nodeType !== 1) return;
      if (!elementHasOwnText(node)) return;
      if (shouldSkipDimmingForLinkColor(node)) return;
      if (node.closest('[data-affo-substack-dim]')) return;
      try {
        var style = getComputedStyle(node);
        var color = style.getPropertyValue('color');
        if (!color || color === 'rgba(0, 0, 0, 0)') return;
        var rgba = getRgbArray(color);
        if (!rgba) return;
        var bgBrightness = getAncestorBackgroundBrightness(node);
        var effectiveBrightness = calcEffectiveColorBrightness(rgba, bgBrightness);
        if (effectiveBrightness === null || effectiveBrightness <= SUBSTACK_ROULETTE_TARGET_TEXT_BRIGHTNESS || bgBrightness < 145) return;
        var contrast = Math.abs(bgBrightness - effectiveBrightness);
        var colorfulness = calcColorfulness(rgba);
        var isLink = String(node.tagName || '').toUpperCase() === 'A';
        var isArticleBodyText = isLikelyArticleBodyText(node);
        var minContrast = isLink ? 96 : 132;
        var maxColorfulness = isLink ? 32 : 40;
        if (!isArticleBodyText && contrast > minContrast && colorfulness > maxColorfulness) return;
        node.setAttribute('data-affo-substack-dim', '');
        node.style.setProperty('--affo-substack-dim-brightness', +((SUBSTACK_ROULETTE_TARGET_TEXT_BRIGHTNESS / effectiveBrightness) * 100).toFixed(1) + '%');
        markedCount += 1;
      } catch (_) { }
    });
    if (!markedCount || !document.head) return;
    var styleEl = document.createElement('style');
    styleEl.id = SUBSTACK_ROULETTE_DIMMING_STYLE_ID;
    styleEl.textContent = getSubstackRouletteDimmingCss();
    document.head.appendChild(styleEl);
    ensureStyleOrderChaser();
  }

  function scheduleSubstackRouletteDimming() {
    if (!substackRouletteActive || pendingDimmingTimer !== null) return;
    var generation = ++dimmingGeneration;
    pendingDimmingTimer = setTimeout(function () {
      pendingDimmingTimer = null;
      try { applySubstackRouletteDimming(); } catch (_) { }
      // The settled pass already covers fonts that finished within the 250 ms window.
      if (document.fonts && document.fonts.status === 'loading') {
        document.fonts.ready.then(function () {
          if (generation !== dimmingGeneration) return;
          try { applySubstackRouletteDimming(); } catch (_) { }
        }).catch(function () { });
      }
    }, 250);
  }

  // --- Runtime css2 URL lookup ---
  var css2UrlMemo = {};
  var css2UrlPromises = {};

  function resolveCss2Url(fontName, options) {
    var opts = options || {};
    var key = String(fontName || '').trim();
    if (!key || key.toLowerCase() === 'default') return Promise.resolve('');
    var memoKey = key + '|' + (opts.fallbackWhenMissing ? 'fallback' : 'strict');
    if (Object.prototype.hasOwnProperty.call(css2UrlMemo, memoKey)) {
      return Promise.resolve(css2UrlMemo[memoKey]);
    }
    if (css2UrlPromises[memoKey]) return css2UrlPromises[memoKey];

    css2UrlPromises[memoKey] = sendBackgroundMessage({
      type: 'resolveCss2Url',
      fontName: key,
      fallbackWhenMissing: !!opts.fallbackWhenMissing
    }).then(function (response) {
      var css2Url = response && response.ok ? (response.css2Url || '') : '';
      css2UrlMemo[memoKey] = css2Url;
      delete css2UrlPromises[memoKey];
      if (css2Url) {
        debugLog(`[AFFO Content] Resolved css2Url for ${key}: ${css2Url}`);
      } else {
        debugLog(`[AFFO Content] No css2Url resolved for ${key}`);
      }
      return css2Url;
    }).catch(function (e) {
      delete css2UrlPromises[memoKey];
      debugLog(`[AFFO Content] Failed to resolve css2Url for ${key}:`, e);
      return '';
    });

    return css2UrlPromises[memoKey];
  }

  function resolveCss2UrlsForEntry(entry) {
    var names = {};
    ['body', 'serif', 'sans', 'mono'].forEach(function (fontType) {
      var cfg = entry && entry[fontType];
      if (cfg && cfg.fontName && !shouldTreatFontConfigAsLocal(cfg)) names[cfg.fontName] = true;
    });
    return Promise.all(Object.keys(names).map(resolveCss2Url)).then(function () { });
  }

  // --- Custom font definitions ---
  function normalizeLocalFontsValue(value) {
    if (globalThis.AFFOLocalFontUtils && typeof AFFOLocalFontUtils.normalizeLocalFonts === 'function') {
      return AFFOLocalFontUtils.normalizeLocalFonts(value);
    }
    return Array.isArray(value) ? value.filter(Boolean) : [];
  }

  function isLocalFontConfig(fontConfig) {
    if (globalThis.AFFOLocalFontUtils && typeof AFFOLocalFontUtils.isLocalFontConfig === 'function') {
      return AFFOLocalFontUtils.isLocalFontConfig(fontConfig);
    }
    return !!(fontConfig && fontConfig.fontSource === 'local');
  }

  function isConfiguredLocalFontName(fontName) {
    return !!(fontName && localFontNames.indexOf(fontName) !== -1);
  }

  function shouldTreatFontConfigAsLocal(fontConfig) {
    return !!(fontConfig && fontConfig.fontName && (isLocalFontConfig(fontConfig) || isConfiguredLocalFontName(fontConfig.fontName)));
  }

  // --- Module-level selector & inline-apply helpers ---
  function isHostOrSubdomain(host, root) {
    var normalizedHost = String(host || '').toLowerCase();
    var normalizedRoot = String(root || '').toLowerCase();
    return normalizedHost === normalizedRoot || normalizedHost.endsWith('.' + normalizedRoot);
  }

  var isXCom = isHostOrSubdomain(currentOrigin, 'x.com') || isHostOrSubdomain(currentOrigin, 'twitter.com');
  var isChatGpt = AFFOSiteDetection.isChatGptHost(currentOrigin);
  // Use semantic application content, independent of private message markup.
  var CHATGPT_CONTENT_ROOT_SELECTOR = AFFOSiteDetection.CHATGPT_CONTENT_ROOT_SELECTOR;
  var CHATGPT_UI_SELECTOR = 'header, [role="toolbar"], [role="button"], [contenteditable]:not([contenteditable="false"]), [role="textbox"], input, select, textarea, label, [role="dialog"], [aria-modal="true"]';
  var CHATGPT_UI_EXCLUDE = ':not(:is(' + CHATGPT_UI_SELECTOR + ')):not(:is(' + CHATGPT_UI_SELECTOR + ') *)';
  var BODY_EXCLUDED_BRANCHES = [
    HEADING_SELECTOR, AFFO_SPECIAL_TEXT, 'button', '[role="dialog"]', '[data-affo-guard]', 'pre', 'code', 'kbd', 'samp', 'tt',
    'nav', 'footer', 'aside', 'form', '[role="navigation"]', '[role="banner"]',
    '[role="contentinfo"]', '[role="complementary"]', ':is(' + SUBSTACK_BUTTON_EXCLUDE_SELECTOR + ')'
  ];
  var BODY_BRANCH_EXCLUDE = BODY_EXCLUDED_BRANCHES.map(function (selector) {
    return ':not(' + selector + '):not(' + selector + ' *)';
  }).join('');
  function usesHybridInlineTmiSelectors() {
    return isXCom && shouldUseInlineApply();
  }
  function getBodyExcludeSelector() {
    return ':not(.no-affo)' + BODY_BRANCH_EXCLUDE +
      getPostHeaderExcludeSelector() + getCommentExcludeSelector() + getArticleDeckExcludeSelector() + DROP_CAP_EXCLUDE;
  }

  function getBodyTargetSelector(extraExclude) {
    var exclude = getBodyExcludeSelector() + (extraExclude || '');
    if (isChatGpt) {
      var root = 'body ' + CHATGPT_CONTENT_ROOT_SELECTOR;
      return root + ' *' + exclude + CHATGPT_UI_EXCLUDE;
    }
    return 'body ' + exclude;
  }

  function getBodyGeneralSelector() {
    var target = getBodyTargetSelector();
    return isChatGpt ? target : 'body, ' + target;
  }

  function isInlineBodyTarget(el, selector) {
    if (!isXCom || el === document.body) return true;
    // Preserve SVG text and HTML inside foreignObject, but skip icon paths.
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return elementHasOwnText(el);
    // Keep paragraph line boxes and semantic elements. A layout wrapper
    // only supplies typography if it has text or an independently unstyled child.
    return (el.tagName !== 'DIV' && el.tagName !== 'SPAN') ||
      isHybridInlineTarget(el, 'body', selector);
  }

  function getBodySemanticSelector(selector) {
    return isChatGpt
      ? 'body ' + CHATGPT_CONTENT_ROOT_SELECTOR + ' ' + selector + CHATGPT_UI_EXCLUDE
      : 'body ' + selector;
  }

  function isInOrContainsChatGptContent(node) {
    if (!isChatGpt) return true;
    var element = closestElementForNode(node);
    if (!element) return false;
    try {
      if (element.matches && element.matches(CHATGPT_CONTENT_ROOT_SELECTOR)) return true;
      if (element.closest && element.closest(CHATGPT_CONTENT_ROOT_SELECTOR)) return true;
      return !!(element.querySelector && element.querySelector(CHATGPT_CONTENT_ROOT_SELECTOR));
    } catch (_) {
      return false;
    }
  }

  function isInsideChatGptContent(node) {
    if (!isChatGpt) return true;
    var element = closestElementForNode(node);
    try {
      return !!(element && element.closest && element.closest(CHATGPT_CONTENT_ROOT_SELECTOR));
    } catch (_) {
      return false;
    }
  }

  function getAffoSelector(ft) {
    if (ft === 'body') {
      return getBodyTargetSelector();
    }
    return isXCom ? getHybridSelector(ft) : '[data-affo-font-type="' + ft + '"]' + getArticleDeckExcludeSelector();
  }

  function getBodyFontSizeScaleExtraSelector() {
    var guard = ':not(.no-affo):not([data-affo-guard]):not([data-affo-guard] *)' + getCommentExcludeSelector() + DROP_CAP_EXCLUDE + AFFO_SPECIAL_EXCLUDE;
    if (isChatGpt) {
      return 'body ' + CHATGPT_CONTENT_ROOT_SELECTOR + ' :is(h1, h2, h3, h4, h5, h6)' + guard + CHATGPT_UI_EXCLUDE;
    }
    var nonChrome = ':not(nav *):not(footer *):not(aside *):not(button *):not(form *):not([role="navigation"] *):not([role="contentinfo"] *):not([role="complementary"] *):not([role="dialog"] *):not(.site-header *):not(.sidebar *):not(.toc *):not([class*="widget"]):not([class*="widget"] *)';
    var contentScope = ':is(main, article, [role="main"], .post, .post-content, .entry-content, .article, .story, .content, .markup, .available-content)';
    var headings = 'body ' + contentScope + ' :is(h1, h2, h3, h4, h5, h6)' + guard + nonChrome;
    var articleDeck = ARTICLE_DECK_SELECTOR + guard;
    var xAuthor = isXCom
      ? ', article [data-testid="User-Name"]' + guard + ', article [data-testid="User-Name"] :is(div, span, a, time)' + guard
      : '';
    return headings + ', ' + articleDeck + xAuthor;
  }

  function getThirdManInTextSelector(fontType) {
    return joinTmiTextExcludedSelectors([
      'html body div[data-affo-font-type="' + fontType + '"]',
      'html body blockquote[data-affo-font-type="' + fontType + '"]',
      'html body p[data-affo-font-type="' + fontType + '"]',
      'html body span[data-affo-font-type="' + fontType + '"]',
      'html body a[data-affo-font-type="' + fontType + '"]:not(.footnote-anchor)',
      'html body em[data-affo-font-type="' + fontType + '"]',
      'html body i[data-affo-font-type="' + fontType + '"]',
      'html body td[data-affo-font-type="' + fontType + '"]',
      'html body th[data-affo-font-type="' + fontType + '"]',
      'html body li[data-affo-font-type="' + fontType + '"]',
      'html body p[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body span[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body td[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body th[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body li[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body div[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body blockquote[data-affo-font-type="' + fontType + '"] a:not(.footnote-anchor)',
      'html body p[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body span[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body a[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body td[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body th[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body li[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body div[data-affo-font-type="' + fontType + '"] :where(em, i)',
      'html body blockquote[data-affo-font-type="' + fontType + '"] :where(em, i)'
    ]);
  }

  function appendAnchorColorExclude(selector) {
    return selector + ':not(a):not(a *):not(:has(a))';
  }

  function getThirdManInColorSelector(fontType) {
    return [
      'html body div[data-affo-font-type="' + fontType + '"]',
      'html body blockquote[data-affo-font-type="' + fontType + '"]',
      'html body p[data-affo-font-type="' + fontType + '"]',
      'html body span[data-affo-font-type="' + fontType + '"]',
      'html body em[data-affo-font-type="' + fontType + '"]',
      'html body i[data-affo-font-type="' + fontType + '"]',
      'html body td[data-affo-font-type="' + fontType + '"]',
      'html body th[data-affo-font-type="' + fontType + '"]',
      'html body li[data-affo-font-type="' + fontType + '"]'
    ].map(function (selector) {
      return appendAnchorColorExclude(appendTmiTextExclude(selector));
    }).join(', ');
  }

  function hasFontSizeScale(fontConfig) {
    return !!(fontConfig && fontConfig.fontSizeScale != null && isFinite(Number(fontConfig.fontSizeScale)));
  }

  function getFontSizeScaleAttr(fontType, suffix) {
    return 'data-affo-' + suffix + '-font-size-' + fontType;
  }

  function getFontSizeScaleSelector(fontType) {
    if (fontType === 'body') {
      var bodySelectors = [getAffoSelector('body'), getBodyFontSizeScaleExtraSelector()];
      return bodySelectors.filter(function (selector) { return !!selector; }).join(', ');
    }
    if (fontType === 'serif' || fontType === 'sans' || fontType === 'mono') {
      return usesHybridInlineTmiSelectors() ? getAffoSelector(fontType) : getThirdManInTextSelector(fontType);
    }
    return '';
  }

  function isBodyFontSizeScaleTarget(element) {
    if (!element || element.nodeType !== 1) return false;
    var tagName = String(element.tagName || '').toUpperCase();
    if (/^H[1-6]$/.test(tagName)) return true;
    if (elementOwnsTmiText(element)) return true;
    if (isInsideArticleDeck(element)) return true;
    if (isXCom && element.matches && element.matches('[data-testid="User-Name"]')) return true;
    return false;
  }

  function filterFontSizeScaleTargets(fontType, targets) {
    var list = Array.prototype.slice.call(targets || []);
    return fontType === 'body' ? list.filter(isBodyFontSizeScaleTarget) : filterInlineTmiTargets(fontType, list);
  }

  function getFontSizeScaleTargets(fontType) {
    var selector = getFontSizeScaleSelector(fontType);
    return selector ? filterFontSizeScaleTargets(fontType, document.querySelectorAll(selector)) : [];
  }

  function getFontSizeScaleTargetsInRoots(fontType, roots) {
    var selector = getFontSizeScaleSelector(fontType);
    if (!selector || !roots || roots.length === 0) return [];

    var targets = new Set();
    roots.forEach(function (root) {
      if (!root || root.nodeType !== 1) return;
      try {
        if (root.matches && root.matches(selector)) targets.add(root);
        if (root.querySelectorAll) {
          root.querySelectorAll(selector).forEach(function (element) { targets.add(element); });
        }
      } catch (_) { }
    });
    return filterFontSizeScaleTargets(fontType, Array.from(targets));
  }

  function restoreScaledFontSizeElement(el, fontType) {
    if (!el || !el.style) return;
    var scaledAttr = getFontSizeScaleAttr(fontType, 'scaled');
    if (!el.hasAttribute(scaledAttr)) return;

    restoreScaledFontSizeElementStyle(el, fontType);
    el.removeAttribute(scaledAttr);
    el.removeAttribute(getFontSizeScaleAttr(fontType, 'original-computed'));
    el.removeAttribute(getFontSizeScaleAttr(fontType, 'original-inline'));
    el.removeAttribute(getFontSizeScaleAttr(fontType, 'original-inline-priority'));
  }

  function restoreScaledFontSizeElementStyle(el, fontType) {
    if (!el || !el.style) return;
    var inlineAttr = getFontSizeScaleAttr(fontType, 'original-inline');
    var priorityAttr = getFontSizeScaleAttr(fontType, 'original-inline-priority');
    var originalInline = el.getAttribute(inlineAttr);
    var originalPriority = el.getAttribute(priorityAttr) || '';

    if (originalInline && originalInline !== '__AFFO_EMPTY__') {
      el.style.setProperty('font-size', originalInline, originalPriority);
    } else {
      el.style.removeProperty('font-size');
    }
  }

  function clearFontSizeScale(fontType) {
    // Both CSS and inline scaling register the type before writing any markers.
    if (!fontSizeScaleConfigs[fontType]) return;
    delete fontSizeScaleConfigs[fontType];
    try {
      document.querySelectorAll('[' + getFontSizeScaleAttr(fontType, 'scaled') + ']').forEach(function (el) {
        restoreScaledFontSizeElement(el, fontType);
      });
    } catch (_) { }
    refreshFontSizeScaleObserver();
  }

  function clearAllFontSizeScales() {
    ['body', 'serif', 'sans', 'mono'].forEach(clearFontSizeScale);
  }

  function applyFontSizeScaleToTargets(fontConfig, fontType, targets) {
    var steps = fontSizeScaleSteps(fontConfig, fontType, targets);
    var result;
    do { result = steps.next(); } while (!result.done);
    return result.value;
  }

  function* fontSizeScaleSteps(fontConfig, fontType, targets) {
    var scale = Number(fontConfig.fontSizeScale);
    var scaledAttr = getFontSizeScaleAttr(fontType, 'scaled');
    var computedAttr = getFontSizeScaleAttr(fontType, 'original-computed');
    var inlineAttr = getFontSizeScaleAttr(fontType, 'original-inline');
    var priorityAttr = getFontSizeScaleAttr(fontType, 'original-inline-priority');
    // A normal inline size still loses to a layered important declaration.
    var priority = 'important';
    var pendingSizes = new WeakSet();
    var count = 0;

    try {
      for (var el of targets) {
        yield;
        if (!el || !el.style || !el.isConnected || el.closest('[data-affo-guard], .no-affo')) continue;

        var originalSize = Number(el.getAttribute(computedAttr));
        if (!el.hasAttribute(scaledAttr) || !isFinite(originalSize) || originalSize <= 0) {
          var computed = window.getComputedStyle(el);
          originalSize = parseFloat(computed.getPropertyValue('font-size'));
          if (!isFinite(originalSize) || originalSize <= 0) continue;

          // A late-added inline descendant may already inherit the scaled px
          // size of a text-owning ancestor. In that case no direct write is
          // needed; scaling it again would compound the percentage.
          var scaledAncestor = el.parentElement && el.parentElement.closest('[' + scaledAttr + ']');
          // A marker added in this read pass still has its original size.
          // Equal publisher sizes on a parent and child need separate writes.
          if (scaledAncestor && !pendingSizes.has(scaledAncestor)) {
            var ancestorSize = parseFloat(window.getComputedStyle(scaledAncestor).getPropertyValue('font-size'));
            if (isFinite(ancestorSize) && Math.abs(ancestorSize - originalSize) < 0.05) continue;
          }

          var originalInline = el.style.getPropertyValue('font-size');
          var originalPriority = el.style.getPropertyPriority('font-size');
          el.setAttribute(computedAttr, String(originalSize));
          el.setAttribute(inlineAttr, originalInline || '__AFFO_EMPTY__');
          el.setAttribute(priorityAttr, originalPriority || '');
          pendingSizes.add(el);
          el.setAttribute(scaledAttr, 'true');
        }
      }

      for (el of targets) {
        yield;
        if (!el || !el.style || !el.isConnected || !el.hasAttribute(scaledAttr) || el.closest('[data-affo-guard], .no-affo')) continue;

        originalSize = Number(el.getAttribute(computedAttr));
        if (!isFinite(originalSize) || originalSize <= 0) continue;

        var scaledSize = +(originalSize * scale / 100).toFixed(3);
        var scaledValue = scaledSize + 'px';
        if (el.style.getPropertyValue('font-size') !== scaledValue ||
          el.style.getPropertyPriority('font-size') !== priority) {
          el.style.setProperty('font-size', scaledValue, priority);
          count++;
        }
      }
    } catch (e) {
      debugLog('[AFFO Content] Error applying font size scale for ' + fontType + ':', e);
    }

    return count;
  }

  function applyFontSizeScale(fontConfig, fontType) {
    if (!hasFontSizeScale(fontConfig)) {
      clearFontSizeScale(fontType);
      return;
    }

    fontSizeScaleConfigs[fontType] = fontConfig;
    var targets = Array.prototype.slice.call(getFontSizeScaleTargets(fontType));
    var count = applyFontSizeScaleToTargets(fontConfig, fontType, targets);

    refreshFontSizeScaleObserver();
    elementLog('[AFFO Content] Applied font size scale ' + Number(fontConfig.fontSizeScale) + '% to ' + count + ' changed ' + fontType + ' elements');
  }

  function applyFontSizeScaleInRoots(fontConfig, fontType, roots) {
    if (!hasFontSizeScale(fontConfig)) return;
    var targets = getFontSizeScaleTargetsInRoots(fontType, roots);
    var count = applyFontSizeScaleToTargets(fontConfig, fontType, targets);
    if (count > 0) {
      elementLog('[AFFO Content] Incrementally scaled ' + count + ' new ' + fontType + ' elements');
    }
  }

  async function applyInlineFontSizeScale(cfg, fontType, roots, verification) {
    if (inlineConfigs[fontType] !== cfg) return;
    var config = cfg.fontConfig || {};
    if (hasFontSizeScale(config)) {
      fontSizeScaleConfigs[fontType] = config;
      var targets = roots ? getFontSizeScaleTargetsInRoots(fontType, roots) : getFontSizeScaleTargets(fontType);
      if (verification && !verification.full) {
        // Scaling includes some unmarked links/emphasis descendants. Keep
        // discovering those, but don't repeat the verified targets' DOM reads.
        targets = targets.filter(function (el) { return !verification.checked.has(el) || verification.repairs.has(el); });
      }
      if (targets.length) await queueInlineWork(fontSizeScaleSteps(config, fontType, targets), cfg, fontType);
    } else if (!roots && fontSizeScaleConfigs[fontType]) {
      delete fontSizeScaleConfigs[fontType];
      var previous = document.querySelectorAll('[' + getFontSizeScaleAttr(fontType, 'scaled') + ']');
      if (previous.length) await queueInlineWork((function* () {
        for (var el of previous) {
          if (el.isConnected) restoreScaledFontSizeElement(el, fontType);
          yield;
        }
      })(), cfg, fontType);
    }
    if (inlineConfigs[fontType] === cfg) refreshFontSizeScaleObserver();
  }

  function clearFontSizeScalesNotInEntry(entry) {
    ['body', 'serif', 'sans', 'mono'].forEach(function (fontType) {
      if (!hasFontSizeScale(entry && entry[fontType])) clearFontSizeScale(fontType);
    });
  }

  function getActiveFontSizeScaleTypes() {
    return ['body', 'serif', 'sans', 'mono'].filter(function (fontType) {
      return hasFontSizeScale(fontSizeScaleConfigs[fontType]);
    });
  }

  function reapplyActiveFontSizeScales(fontTypes) {
    var types = fontTypes && fontTypes.length ? fontTypes : getActiveFontSizeScaleTypes();
    types.forEach(function (fontType) {
      if (hasFontSizeScale(fontSizeScaleConfigs[fontType])) {
        applyFontSizeScale(fontSizeScaleConfigs[fontType], fontType);
      }
    });
  }

  function refreshFontSizeScaleObserver() {
    if (getActiveFontSizeScaleTypes().length > 0) {
      ensureFontSizeScaleObserver();
    } else {
      cleanupFontSizeScaleObserver();
    }
  }

  function reapplyFontSizeScalesAfterNavigation() {
    // The shared recovery handler already scales types owned by inline apply.
    var activeTypes = getActiveFontSizeScaleTypes().filter(function (ft) { return !inlineConfigs[ft]; });
    if (activeTypes.length === 0) return;
    var tmiTypes = activeTypes.filter(function (ft) { return ft !== 'body'; });
    if (tmiTypes.length > 0 && !usesHybridInlineTmiSelectors()) {
      rewalkTmiTypes(tmiTypes, function () { reapplyActiveFontSizeScales(activeTypes); });
    } else {
      reapplyActiveFontSizeScales(activeTypes);
    }
  }

  function reapplyFontSizeScalesOnFocus() {
    getActiveFontSizeScaleTypes().forEach(function (ft) {
      if (!inlineConfigs[ft]) applyFontSizeScale(fontSizeScaleConfigs[ft], ft);
    });
  }

  function reapplyPageTypographyAfterNavigation() {
    reapplyAllInlineStyles();
    reapplyFontSizeScalesAfterNavigation();
  }

  // ---- Unified DOM-mutation dispatcher -------------------------------------
  // One MutationObserver feeds every mutation-driven consumer. It computes the
  // meaningful added subtree roots ONCE per batch (instead of three observers
  // each scanning the same mutation records) and, after a single shared
  // debounce, dispatches scoped work to whichever consumers are active. Scoped
  // work only touches the newly added subtrees rather than re-walking and
  // re-applying across the whole document.
  function anyMutationConsumerActive() {
    return inlineObserverWanted ||
      getObservedTmiCssTypes().length > 0 ||
      getActiveFontSizeScaleTypes().length > 0;
  }

  // Streaming can populate a paragraph after its empty/short element was
  // ignored. Revisit only that text owner; an already classified paragraph
  // inherits the injected CSS for subsequent tokens without another walk.
  function getChatGptStreamTextRoot(node) {
    if (!isChatGpt || !node || node.nodeType !== 3 || getObservedTmiCssTypes().length === 0) return null;
    var parent = node.parentElement;
    if (!parent || parent.hasAttribute('data-affo-font-type')) return null;
    if (!isInsideChatGptContent(parent) || isInsideTmiPrunedSubtree(parent)) return null;
    if (!elementHasOwnText(parent)) return null;
    return parent;
  }

  function getHybridMutationSelector() {
    if (!usesHybridInlineTmiSelectors()) return '';
    return ['serif', 'sans', 'mono'].filter(function (ft) {
      return inlineConfigs[ft] || fontSizeScaleConfigs[ft];
    }).map(getAffoSelector).join(', ');
  }

  function getInlineMutationRoot(node, hybridSelector) {
    if (node.nodeType === 3) {
      var streamRoot = getChatGptStreamTextRoot(node);
      if (streamRoot) return streamRoot;
      var parent = node.parentElement;
      // A previously empty Body wrapper may now own even a one-character label.
      if (inlineConfigs.body && usesHybridInlineTmiSelectors()) return elementHasOwnText(parent) ? parent : null;
      return hybridSelector && parent && elementHasOwnText(parent) ? parent.closest(hybridSelector) : null;
    }
    if (!isMeaningfulInlineAddedNode(node)) return null;
    return (hybridSelector && node.closest(hybridSelector)) || node;
  }

  function ensureSharedDomObserver() {
    if (sharedDomObserver) return;
    sharedDomObserver = new MutationObserver(function (muts) {
      if (!anyMutationConsumerActive()) return;

      // Single pass over the batch: collect meaningful added subtree roots.
      var newRoots = null;
      var revealed = null;
      var hybridSelector = getHybridMutationSelector();
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (isInsideInteractiveSubtree(m.target)) continue;
        if (m.type === 'attributes') {
          var target = m.target;
          if (deferredTmiRoots.has(target) &&
              (m.attributeName === 'hidden' || (target.tagName === 'DETAILS' && target.open)) &&
              !insideCollapsedTmiRoot(target)) {
            deferredTmiRoots.delete(target);
            if (!revealed) revealed = [];
            revealed.push(target);
          }
          continue;
        }
        if (m.type === 'characterData') {
          var textRoot = getInlineMutationRoot(m.target, hybridSelector);
          if (textRoot) {
            if (!newRoots) newRoots = [];
            newRoots.push(textRoot);
          }
          continue;
        }
        var added = m.addedNodes;
        if (!added || added.length === 0) continue;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          try {
            var root = getInlineMutationRoot(n, hybridSelector);
            if (root) {
              if (!newRoots) newRoots = [];
              newRoots.push(root);
            }
          } catch (_) { }
        }
      }
      // A disclosure is already on screen. Bypass the insertion debounce.
      if (revealed) dispatchMeaningfulMutations(revealed);
      if (!newRoots) return;

      // Inline-apply consumer also tracks activity and keeps polling alive.
      if (inlineObserverWanted && Object.keys(inlineConfigs).length > 0) {
        sharedInlineLastActivityAt = Date.now();
        if (sharedInlineTimers.length === 0) ensureSharedInlinePolling();
      }

      for (var k = 0; k < newRoots.length; k++) pendingMeaningfulRoots.add(newRoots[k]);

      // Keep a bounded batch window: continuous streaming must not postpone
      // classification indefinitely by resetting the timer for every token.
      if (sharedDomDebounceTimer) {
        if (isChatGpt || usesHybridInlineTmiSelectors() || (startBeforeParsing && document.readyState === 'loading')) return;
        clearTimeout(sharedDomDebounceTimer);
      }
      sharedDomDebounceTimer = setTimeout(function flushAddedRoots() {
        // Parser insertions can otherwise walk the same uncollapsed article
        // while the main walker is waiting for Minerva to wrap its sections.
        if (minervaWaitUntil && getAffoNow() < minervaWaitUntil) {
          sharedDomDebounceTimer = setTimeout(flushAddedRoots, 100);
          return;
        }
        sharedDomDebounceTimer = null;
        var roots = Array.from(pendingMeaningfulRoots);
        pendingMeaningfulRoots.clear();
        dispatchMeaningfulMutations(roots);
      }, INLINE_REAPPLY_DEBOUNCE_MS);
    });
    sharedDomObserver.observe(document.documentElement || document, {
      childList: true, subtree: true, characterData: isChatGpt || usesHybridInlineTmiSelectors(),
      attributeFilter: ['hidden', 'open']
    });
    debugLog('[AFFO Content] Created unified DOM mutation observer');
  }

  function maybeCleanupSharedDomObserver() {
    if (anyMutationConsumerActive()) return;
    if (sharedDomObserver) {
      try { sharedDomObserver.disconnect(); } catch (_) { }
      sharedDomObserver = null;
      deferredTmiRoots = new WeakSet();
      debugLog('[AFFO Content] Disconnected unified DOM mutation observer');
    }
    if (sharedDomDebounceTimer) {
      try { clearTimeout(sharedDomDebounceTimer); } catch (_) { }
      sharedDomDebounceTimer = null;
    }
    pendingMeaningfulRoots.clear();
    if (dynamicMutationJob) {
      dynamicMutationJob.roots.clear();
      if (dynamicMutationJob.cancel) dynamicMutationJob.cancel();
      dynamicMutationJob = null;
    }
  }

  // X has deep wrapper trees. Reuse the parent's exclusion result during
  // each work chunk. Nodes may move between chunks, so start fresh on resume.
  function* inlineBodySteps(cfg, roots, repairOnly) {
    const group = { cfg, fontType: 'body', roots: roots || [document.body] };
    const scale = cfg.comparison.scale;
    const targets = [];
    const hasTypography = cfg.comparison.normal.length > 0 || !!cfg.comparison.color;
    const selector = isXCom ? '*' : getBodyGeneralSelector();
    const excluded = isXCom ? BODY_EXCLUDED_BRANCHES.concat('.post-header', '.no-affo',
      ARTICLE_DECK_SELECTOR, PROTECTED_DROP_CAP_SELECTOR, shouldIgnoreComments() ? ['.comments-page'] : []).join(', ') : '';
    // The parent already passed the branch checks. Only the child itself
    // can introduce an exclusion during the wrapper eligibility test.
    const childSelector = isXCom ? ':not(' + excluded + ', ' + HEADING_SELECTOR + ')' : selector;
    const extras = scale && isXCom ? getBodyFontSizeScaleExtraSelector() : '';
    function collectScaleTarget(el) {
      if (!isBodyFontSizeScaleTarget(el)) return;
      if (!repairOnly || inlineFontSizeNeedsRepair(el, cfg, true)) targets.push(el);
    }

    let ancestry = new WeakMap();
    let sequence = inlineWorkChunkSequence;
    for (const el of inlineGroupElements(group, selector)) {
      yield;
      if (!el.isConnected || !document.body?.contains(el)) continue;
      if (!hasTypography && el.__affoOriginalInline) restoreProtectedInlineElement(el);
      let eligible = true;
      if (isXCom) {
        if (sequence !== inlineWorkChunkSequence) {
          sequence = inlineWorkChunkSequence;
          ancestry = new WeakMap();
        }
        const parent = el.parentElement;
        const blocked = ancestry.has(parent) ? ancestry.get(parent) || el.matches(excluded) : !!el.closest(excluded);
        ancestry.set(el, blocked);
        eligible = !blocked && !el.matches(HEADING_SELECTOR);
        if (scale && el !== document.body && (eligible || el.matches(extras))) collectScaleTarget(el);
      } else if (!el.matches(selector) || el.closest('.no-affo')) continue;

      if (!hasTypography || !eligible || !isInlineBodyTarget(el, childSelector)) continue;
      if (repairOnly && !inlineTypographyNeedsRepair(el, cfg, 'body')) continue;
      const records = bodyInlineRecords(el, cfg);
      applyAffoProtection(el, cfg.cssPropsObject, null, records);
      applyAffoTextColor(el, cfg.fontConfig.fontColor, cfg.comparison.color);
    }
    if (!scale) return;
    // Other sites retain their scoped selector, including ChatGPT message
    // roots, article headings and decks that are outside normal typography.
    if (!isXCom) {
      for (const el of inlineGroupElements(group, scale.selector)) {
        yield;
        if (el.isConnected && el.matches(scale.selector)) collectScaleTarget(el);
      }
    }
    // Measure only after typography writes, then scale from original sizes.
    if (targets.length) yield* fontSizeScaleSteps(cfg.fontConfig, 'body', targets);
  }

  function applyInlineBody(cfg, roots, repairOnly) {
    if (cfg.comparison.scale && !roots) fontSizeScaleConfigs.body = cfg.fontConfig;
    return queueInlineWork(inlineBodySteps(cfg, roots, repairOnly), cfg, 'body');
  }

  async function applyInlineStylesInRoots(roots) {
    var groups = [];
    for (var ft of Object.keys(inlineConfigs)) {
      var cfg = inlineConfigs[ft];
      if (ft !== 'body') {
        groups.push({ roots: roots, cfg: cfg, fontType: ft });
        continue;
      }
      await applyInlineBody(cfg, roots, false);
    }
    await applyTmiProtectionBatch(groups);
  }

  function getMutationTmiTypes() {
    if (usesHybridInlineTmiSelectors()) return [];
    return ['serif', 'sans', 'mono'].filter(function (ft) {
      return (inlineObserverWanted && !!inlineConfigs[ft]) ||
        getObservedTmiCssTypes().indexOf(ft) !== -1 || !!fontSizeScaleConfigs[ft];
    });
  }

  // Keep one yielded scan in flight. Mutations received during a scan join its
  // next batch, rather than starting overlapping walkers over the same nodes.
  function dispatchMeaningfulMutations(roots) {
    if (!roots || roots.length === 0 || !anyMutationConsumerActive()) return;
    if (dynamicMutationJob) {
      roots.forEach(function (root) { dynamicMutationJob.roots.add(root); });
      return dynamicMutationJob.promise;
    }
    var job = { roots: new Set(roots), cancel: null, promise: null };
    dynamicMutationJob = job;
    job.promise = drainMeaningfulMutations(job).catch(function (error) {
      console.error('[AFFO Content] Dynamic TMI scan failed:', error);
    }).finally(function () {
      if (dynamicMutationJob === job) dynamicMutationJob = null;
    });
    return job.promise;
  }

  async function drainMeaningfulMutations(job) {
    while (dynamicMutationJob === job && job.roots.size > 0) {
      var live = new Set(Array.from(job.roots).filter(function (n) { return n && document.contains(n); }));
      job.roots.clear();
      var topRoots = Array.from(live).filter(function (root) {
        for (var parent = root.parentElement; parent; parent = parent.parentElement) {
          if (live.has(parent)) return false;
        }
        return true;
      });
      // Classify the union once, before any consumer applies inline styles or
      // scaling. CSS-only TMI takes effect incrementally as markers are added.
      await markTypesInRoots(topRoots, getMutationTmiTypes(), job);
      if (dynamicMutationJob !== job) return;
      topRoots = topRoots.filter(function (root) { return document.contains(root); });
      if (inlineObserverWanted) await applyInlineStylesInRoots(topRoots);
      if (dynamicMutationJob !== job) return;
      for (var fontType of getActiveFontSizeScaleTypes()) {
        // Body collects and scales its targets during the same queued traversal.
        if (fontType === 'body' && inlineObserverWanted && inlineConfigs.body) continue;
        if (inlineConfigs[fontType]) await applyInlineFontSizeScale(inlineConfigs[fontType], fontType, topRoots);
        else applyFontSizeScaleInRoots(fontSizeScaleConfigs[fontType], fontType, topRoots);
        if (dynamicMutationJob !== job) return;
      }
    }
  }

  function ensureFontSizeScaleObserver() {
    registerSpaHandler(reapplyPageTypographyAfterNavigation);
    registerFocusHandler(resumeInlineStylesOnFocus);
    ensureSharedDomObserver();
  }

  function cleanupFontSizeScaleObserver() {
    maybeCleanupSharedDomObserver();
  }

  // CSSOM serialization is engine-specific (quotes, colors, axis formatting).
  // Parse expected values off-document and cache a bounded set of comparisons.
  function canonicalInlineValue(prop, value) {
    var text = String(value);
    if (prop.indexOf('--') === 0) return text;
    var key = prop + '\0' + text;
    if (inlineCssValues.has(key)) return inlineCssValues.get(key);
    if (!inlineCssParser) inlineCssParser = document.createElement('span').style;
    inlineCssParser.cssText = '';
    inlineCssParser.setProperty(prop, text, 'important');
    var canonical = inlineCssParser.getPropertyValue(prop);
    if (inlineCssValues.size >= 256) inlineCssValues.clear();
    inlineCssValues.set(key, canonical);
    return canonical;
  }

  // One queue gives all inline consumers a shared main-thread budget. Iterators
  // yield per element, keeping read snapshots ahead of their style writes.
  function queueInlineWork(iterator, cfg, fontType, batch) {
    return new Promise(function (resolve, reject) {
      inlineWorkQueue.push({ iterator: iterator, cfg: cfg, fontType: fontType, batch: batch, resolve: resolve, reject: reject });
      if (!pendingInlineWorkChunk) scheduleInlineWorkChunk();
    });
  }

  function scheduleInlineWorkChunk() {
    if (!inlineWorkChannel) {
      inlineWorkChannel = new MessageChannel();
      inlineWorkChannel.port1.onmessage = function (event) {
        if (event.data === inlineWorkChunkSequence && pendingInlineWorkChunk) pendingInlineWorkChunk();
      };
      document.addEventListener('visibilitychange', function () {
        // A tab can hide after requesting a frame. Resume through a task so
        // completion does not depend on a suspended animation callback.
        if (document.hidden && pendingInlineWorkChunk) inlineWorkChannel.port2.postMessage(inlineWorkChunkSequence);
      });
    }
    var sequence = ++inlineWorkChunkSequence;
    var frame;
    function resume() {
      if (pendingInlineWorkChunk !== resume) return;
      pendingInlineWorkChunk = null;
      if (frame != null) cancelAnimationFrame(frame);
      var started = getAffoNow();
      while (inlineWorkQueue.length) {
        var job = inlineWorkQueue[0];
        try {
          var result = job.batch || inlineConfigs[job.fontType] === job.cfg
            ? job.iterator.next() : { done: true, value: 0 };
          if (result.done) {
            inlineWorkQueue.shift();
            job.resolve(result.value);
          }
        } catch (error) {
          inlineWorkQueue.shift();
          job.reject(error);
        }
        if (getAffoNow() - started >= 8) break;
      }
      if (inlineWorkQueue.length) scheduleInlineWorkChunk();
    }
    pendingInlineWorkChunk = resume;
    // Avoid nested timer clamps, but give rendering a turn every other chunk:
    // a continuous message stream can delay Firefox's rendering opportunities.
    // The sequence also discards messages superseded by popup continuation.
    if (sequence % 2 === 0 && !document.hidden) frame = requestAnimationFrame(resume);
    else inlineWorkChannel.port2.postMessage(sequence);
  }

  function prepareInlineProperty(prop, value) {
    return {
      prop: prop, value: String(value), canonical: canonicalInlineValue(prop, value),
      priority: 'important', customProp: '--affo-' + prop, attribute: 'data-affo-' + prop
    };
  }

  function bodyInlineRecords(el, cfg) {
    return cfg.comparison.bold && (el.tagName === 'STRONG' || el.tagName === 'B')
      ? cfg.comparison.bold : cfg.comparison.normal;
  }

  function prepareInlineComparisons(cfg, fontType) {
    var config = cfg.fontConfig || {};
    return {
      normal: cfg.protection.normalRecords,
      bold: cfg.protection.boldRecords,
      fontName: cfg.cssPropsObject['font-family'] == null ? null : String(cfg.cssPropsObject['font-family']),
      color: config.fontColor ? prepareInlineProperty('color', config.fontColor) : null,
      scale: hasFontSizeScale(config) ? {
        factor: Number(config.fontSizeScale) / 100,
        scaledAttr: getFontSizeScaleAttr(fontType, 'scaled'),
        originalAttr: getFontSizeScaleAttr(fontType, 'original-computed'),
        selector: getFontSizeScaleSelector(fontType)
      } : null
    };
  }

  function inlinePropertyNeedsRepair(el, record) {
    return el.style.getPropertyValue(record.prop) !== record.canonical ||
      el.style.getPropertyPriority(record.prop) !== record.priority ||
      el.style.getPropertyValue(record.customProp) !== record.value ||
      el.style.getPropertyPriority(record.customProp) !== record.priority ||
      el.getAttribute(record.attribute) !== record.value;
  }

  function rememberOriginalInlineProperty(el, prop) {
    if (!el.__affoOriginalInline) el.__affoOriginalInline = new Map();
    if (!el.__affoOriginalInline.has(prop)) {
      el.__affoOriginalInline.set(prop, [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    }
  }

  function applyPreparedInlineProperty(el, record) {
    rememberOriginalInlineProperty(el, record.prop);
    rememberOriginalInlineProperty(el, record.customProp);
    if (el.style.getPropertyValue(record.prop) !== record.canonical || el.style.getPropertyPriority(record.prop) !== record.priority) {
      el.style.setProperty(record.prop, record.value, record.priority);
    }
    if (el.style.getPropertyValue(record.customProp) !== record.value || el.style.getPropertyPriority(record.customProp) !== record.priority) {
      el.style.setProperty(record.customProp, record.value, record.priority);
    }
    setAttributeIfChanged(el, record.attribute, record.value);
  }

  function setImportantStyleIfChanged(el, prop, value) {
    rememberOriginalInlineProperty(el, prop);
    var normalized = canonicalInlineValue(prop, value);
    if (el.style.getPropertyValue(prop) === normalized && el.style.getPropertyPriority(prop) === 'important') {
      return false;
    }
    // Let CSSOM handle the original value, including ignoring invalid input.
    // Writing an empty parse result would incorrectly remove a valid style.
    el.style.setProperty(prop, String(value), 'important');
    return true;
  }

  function setAttributeIfChanged(el, name, value) {
    var normalized = String(value);
    if (el.getAttribute(name) === normalized) return false;
    el.setAttribute(name, normalized);
    return true;
  }

  function applyAffoProtection(el, propsObj, entries, records) {
    if (records) records.forEach(function (record) { applyPreparedInlineProperty(el, record); });
    else (entries || Object.entries(propsObj)).forEach(function ([prop, value]) {
      setImportantStyleIfChanged(el, prop, value);
      setImportantStyleIfChanged(el, '--affo-' + prop, value);
      setAttributeIfChanged(el, 'data-affo-' + prop, value);
    });
    setAttributeIfChanged(el, 'data-affo-protected', 'true');
    if (propsObj['font-family'] != null) {
      setAttributeIfChanged(el, 'data-affo-font-name', propsObj['font-family']);
    }
  }

  function canApplyAffoTextColor(el) {
    if (!el || !el.matches) return false;
    if (el.matches('a, a *')) return false;
    return !(el.querySelector && el.querySelector('a'));
  }

  function applyAffoTextColor(el, colorValue, record) {
    if (!colorValue || !canApplyAffoTextColor(el)) return;
    if (record) { applyPreparedInlineProperty(el, record); return; }
    setImportantStyleIfChanged(el, 'color', colorValue);
    setImportantStyleIfChanged(el, '--affo-color', colorValue);
    setAttributeIfChanged(el, 'data-affo-color', colorValue);
  }

  function clearAffoProtection(el, preserveInline) {
    if (!el || !el.style) return;
    [
      'font-family',
      'font-size',
      'font-weight',
      'line-height',
      'letter-spacing',
      'font-optical-sizing',
      'color',
      'font-stretch',
      'font-style',
      'font-variation-settings'
    ].forEach(function (prop) {
      if (!preserveInline) {
        el.style.removeProperty(prop);
        el.style.removeProperty('--affo-' + prop);
      }
      if (el.removeAttribute) el.removeAttribute('data-affo-' + prop);
    });
    if (el.removeAttribute) {
      el.removeAttribute('data-affo-protected');
      el.removeAttribute('data-affo-font-name');
      el.removeAttribute('data-affo-font-type');
      el.removeAttribute('data-affo-original-font-type');
      el.removeAttribute('data-affo-was-bold');
    }
  }

  function isBoldFontWeightValue(weightValue) {
    if (weightValue == null) return false;
    var normalized = String(weightValue).trim().toLowerCase();
    if (normalized === 'bold' || normalized === 'bolder') return true;
    var numeric = Number(normalized);
    return isFinite(numeric) && numeric >= 700;
  }

  // TMI-aware wrapper: detects computed-bold elements before overwriting, preserves weight 700
  function getTmiElementBoldness(el) {
    // Detect bold BEFORE applying — check prior-run marker or computed style.
    // Some publishers wrap non-bold text in <strong>, so tag semantics alone
    // are not a reliable signal for preserving a 700 weight.
    try {
      if (el.getAttribute('data-affo-was-bold') === 'true') {
        return true;
      }
      return isBoldFontWeightValue(window.getComputedStyle(el).fontWeight);
    } catch (_) { }
    return false;
  }

  function applyTmiProtectionToElements(elements, cfg, fontType, repairOnly, roots) {
    var group = { elements: elements, roots: roots, cfg: cfg, fontType: fontType, repairOnly: repairOnly };
    return applyTmiProtectionBatch([group]).then(function () { return group.applied || 0; });
  }

  function inlineGroupIsCurrent(group) {
    return inlineConfigs[group.fontType] === group.cfg;
  }

  // Ready callers share the next queued batch. Once reading starts, new work
  // gets its own batch; no application waits for a different font to load.
  function applyTmiProtectionBatch(groups) {
    if (!groups.length) return Promise.resolve();
    var batch = pendingTmiProtectionBatch;
    if (!batch) {
      batch = { groups: [], promise: null };
      pendingTmiProtectionBatch = batch;
      batch.promise = queueInlineWork(tmiProtectionBatchSteps(batch), null, null, true);
    }
    groups.forEach(function (group) { batch.groups.push(group); });
    return batch.promise;
  }

  function* inlineGroupElements(group, selector) {
    if (group.discoveredElements) { yield* group.discoveredElements; return; }
    if (group.elements) {
      yield* group.elements;
      return;
    }
    var seen = new Set();
    for (var root of group.roots) {
      if (!inlineGroupIsCurrent(group)) return;
      if (!root || !root.isConnected) continue;
      if (root.matches && root.matches(selector) && !seen.has(root)) {
        seen.add(root);
        yield root;
      }
      var elements = root.querySelectorAll(selector);
      for (var el of elements) {
        if (!seen.has(el)) { seen.add(el); yield el; }
      }
    }
  }

  function* discoverInlineBatchSources(batch) {
    // X uses panel-specific selectors instead of walker markers.
    if (isXCom) return;
    var roots = new Map();
    for (var group of batch.groups) {
      if (group.elements || !inlineGroupIsCurrent(group)) continue;
      group.discoveredElements = [];
      for (var root of group.roots) {
        if (!roots.has(root)) roots.set(root, new Map());
        var types = roots.get(root);
        if (!types.has(group.fontType)) types.set(group.fontType, new Set());
        types.get(group.fontType).add(group);
      }
    }
    var selector = '[data-affo-font-type]' + getArticleDeckExcludeSelector();
    for (var [scope, owners] of roots) {
      if (!scope || !scope.isConnected) continue;
      var lists = [scope.matches && scope.matches(selector) ? [scope] : [], scope.querySelectorAll(selector)];
      for (var list of lists) {
        for (var el of list) {
          var matching = owners.get(el.getAttribute('data-affo-font-type'));
          if (matching) matching.forEach(function (owner) {
            if (inlineGroupIsCurrent(owner)) owner.discoveredElements.push(el);
          });
          yield;
        }
      }
    }
  }

  function* tmiProtectionBatchSteps(batch) {
    if (pendingTmiProtectionBatch === batch) pendingTmiProtectionBatch = null;
    var hybrid = usesHybridInlineTmiSelectors();
    yield* discoverInlineBatchSources(batch);
    var configStates = new Map();
    // Every live root/type snapshots boldness before any batch typography write.
    for (var group of batch.groups) {
      group.targets = [];
      group.boldness = [];
      group.applied = 0;
      group.candidates = 0;
      if (!configStates.has(group.cfg)) configStates.set(group.cfg, { queued: new Set(), checked: new Set(), scale: { checked: new WeakSet(), repairs: new Set(), full: false } });
      var state = configStates.get(group.cfg);
      if (!group.repairOnly) state.scale.full = true;
      group.scaleVerification = state.scale;
      group.selector = getAffoSelector(group.fontType);
      for (var el of inlineGroupElements(group, group.selector)) {
        if (!inlineGroupIsCurrent(group)) break;
        group.candidates++;
        // A repair-only request must never suppress a later full application.
        if (state.queued.has(el) || (group.repairOnly && state.checked.has(el))) { yield; continue; }
        if (el.isConnected && el.matches(group.selector) && !el.closest('[data-affo-guard], .no-affo') &&
            (!hybrid || isHybridInlineTarget(el, group.fontType, group.selector))) {
          if (group.repairOnly && group.cfg.comparison.scale) {
            state.scale.checked.add(el);
            if (inlineFontSizeNeedsRepair(el, group.cfg)) state.scale.repairs.add(el);
          }
          if (!group.repairOnly || inlineTypographyNeedsRepair(el, group.cfg, group.fontType)) {
            state.queued.add(el);
            group.targets.push(el);
            group.boldness.push(group.cfg.inlineEffectiveWeight !== null && getTmiElementBoldness(el));
          }
          if (group.repairOnly) state.checked.add(el);
        }
        yield;
      }
    }
    for (group of batch.groups) {
      for (var i = 0; i < group.targets.length; i++) {
        if (!inlineGroupIsCurrent(group)) break;
        var target = group.targets[i];
        if (target.isConnected && target.matches(group.selector) && !target.closest('[data-affo-guard], .no-affo') &&
            (!hybrid || isHybridInlineTarget(target, group.fontType, group.selector))) {
          applyTmiProtection(target, group.cfg, group.boldness[i]);
          applyAffoTextColor(target, group.cfg.fontConfig && group.cfg.fontConfig.fontColor, group.cfg.comparison.color);
          group.applied++;
        }
        yield;
      }
    }
  }

  function prepareInlineProtection(propsObj, effectiveWeight) {
    var boldProps = propsObj;
    if (effectiveWeight !== null) {
      boldProps = Object.assign({}, propsObj, { 'font-weight': '700' });
      var boldAxes = buildBoldAxisSettings({ variableAxes: extractVariationAxes(propsObj['font-variation-settings']) }, 700);
      if (boldAxes.length > 0) boldProps['font-variation-settings'] = boldAxes.join(', ');
      else delete boldProps['font-variation-settings'];
    }
    return {
      normalEntries: Object.entries(propsObj),
      boldProps: boldProps,
      boldEntries: Object.entries(boldProps),
      normalRecords: Object.entries(propsObj).map(function (entry) { return prepareInlineProperty(entry[0], entry[1]); }),
      boldRecords: Object.entries(boldProps).map(function (entry) { return prepareInlineProperty(entry[0], entry[1]); })
    };
  }

  function applyTmiProtection(el, cfg, isBold) {
    if (isBold === undefined && cfg.inlineEffectiveWeight !== null) isBold = getTmiElementBoldness(el);

    // Resolve bold overrides before writing so recovery never temporarily
    // replaces an already-correct bold weight or variation setting.
    var prepared = cfg.protection;
    var finalProps = cfg.cssPropsObject;
    var entries = prepared.normalEntries;
    var records = prepared.normalRecords;
    if (isBold && cfg.inlineEffectiveWeight !== null) {
      finalProps = prepared.boldProps;
      entries = prepared.boldEntries;
      records = prepared.boldRecords;
      setAttributeIfChanged(el, 'data-affo-was-bold', 'true');
      if (finalProps['font-variation-settings'] == null) {
        el.style.removeProperty('font-variation-settings');
        el.style.removeProperty('--affo-font-variation-settings');
        el.removeAttribute('data-affo-font-variation-settings');
      }
    }
    applyAffoProtection(el, finalProps, entries, records);
  }

  function hasAffoStyleNodes() {
    try {
      return !!(document.head && (
        document.getElementById('a-font-face-off-style-body') ||
        document.getElementById('a-font-face-off-style-serif') ||
        document.getElementById('a-font-face-off-style-sans') ||
        document.getElementById('a-font-face-off-style-mono') ||
        document.getElementById(SUBSTACK_ROULETTE_BEIGE_STYLE_ID) ||
        document.getElementById(SUBSTACK_ROULETTE_DIMMING_STYLE_ID) ||
        document.getElementById(SUBSTACK_ROULETTE_LAYOUT_STYLE_ID)
      ));
    } catch (_) {
      return false;
    }
  }

  function maybeStopStyleOrderChaser() {
    if (!styleOrderChaserObserver) return;
    if (hasAffoStyleNodes()) return;
    try { styleOrderChaserObserver.disconnect(); } catch (_) { }
    styleOrderChaserObserver = null;
    styleOrderChaserMoving = false;
    debugLog('[AFFO Content] Stopped style-order chaser');
  }

  function moveAffoStylesToEnd() {
    if (shouldUseInlineApply()) return;
    if (styleOrderChaserMoving) return;
    var head = document.head;
    if (!head) return;

    var nodes = [];
    try {
      nodes = [
        document.getElementById('a-font-face-off-style-body'),
        document.getElementById('a-font-face-off-style-serif'),
        document.getElementById('a-font-face-off-style-sans'),
        document.getElementById('a-font-face-off-style-mono'),
        document.getElementById(SUBSTACK_ROULETTE_BEIGE_STYLE_ID),
        document.getElementById(SUBSTACK_ROULETTE_DIMMING_STYLE_ID),
        document.getElementById(SUBSTACK_ROULETTE_LAYOUT_STYLE_ID)
      ].filter(function (node) { return !!(node && node.tagName === 'STYLE' && node.parentNode === head); });
    } catch (_) { }

    if (nodes.length === 0) {
      maybeStopStyleOrderChaser();
      return;
    }

    var lastAffo = nodes[nodes.length - 1];
    if (head.lastElementChild === lastAffo) return;

    styleOrderChaserMoving = true;
    try {
      nodes.forEach(function (node) {
        try {
          if (node.parentNode !== head) return;
          // Moving a style element reparses its text, discarding CSSOM edits.
          var applied = panelStyles.get(node);
          if (applied) {
            var css = panelCss(applied.config, applied.rules);
            if (node.textContent !== css) node.textContent = css;
          }
          head.appendChild(node);
          if (applied) applied.sheet = node.sheet;
        } catch (_) { }
      });
    } finally {
      setTimeout(function () { styleOrderChaserMoving = false; }, 50);
    }
  }

  function ensureStyleOrderChaser() {
    if (shouldUseInlineApply()) return;
    if (!document.head) return;
    if (styleOrderChaserObserver) {
      moveAffoStylesToEnd();
      return;
    }

    styleOrderChaserObserver = new MutationObserver(function (muts) {
      if (styleOrderChaserMoving) return;
      if (shouldUseInlineApply()) return;

      var sawStyleOrLink = muts.some(function (m) {
        return Array.prototype.some.call(m.addedNodes || [], function (n) {
          return !!(n && n.nodeType === 1 && (n.nodeName === 'STYLE' || n.nodeName === 'LINK'));
        });
      });
      if (!sawStyleOrLink) return;
      moveAffoStylesToEnd();
    });
    styleOrderChaserObserver.observe(document.head, { childList: true });

    // Reassert ordering after SPA navigations/focus restores.
    registerSpaHandler(moveAffoStylesToEnd);
    registerFocusHandler(moveAffoStylesToEnd);

    debugLog('[AFFO Content] Started style-order chaser');
    moveAffoStylesToEnd();
  }

  function applyInlineStyles(fontConfig, fontType) {
    var promise = applyInlineStylesNow(fontConfig, fontType).catch(function (error) {
      console.error('[AFFO Content] Inline application failed:', error);
      return false;
    });
    var cfg = inlineConfigs[fontType];
    if (cfg) {
      cfg.application = promise;
      promise.then(function () { if (cfg.application === promise) delete cfg.application; });
    }
    return promise;
  }

  function buildInlineFontProperties(fontConfig, fallbackChain) {
    var cssPropsObject = {};

    // Only include font-family if fontName is actually set
    if (fontConfig.fontName && fontConfig.fontName !== 'undefined') {
      cssPropsObject['font-family'] = fallbackChain ? `"${fontConfig.fontName}", ${fallbackChain}` : globalThis.CSS.escape(fontConfig.fontName);
    }

    // Include absolute fontSize if present. Scaled sizes are computed per element below.
    if (!hasFontSizeScale(fontConfig) && fontConfig.fontSize) {
      cssPropsObject['font-size'] = `${fontConfig.fontSize}px`;
    }

    // Registered axes → high-level CSS properties
    var inlineEffectiveWeight = getRequestedCssWeight(fontConfig);
    if (inlineEffectiveWeight !== null) {
      cssPropsObject['font-weight'] = inlineEffectiveWeight;
    }
    if (fontConfig.lineHeight) {
      cssPropsObject['line-height'] = fontConfig.lineHeight;
    }
    if (fontConfig.fontOpticalSizing) cssPropsObject['font-optical-sizing'] = fontConfig.fontOpticalSizing;
    if (fontConfig.letterSpacing != null) {
      cssPropsObject['letter-spacing'] = fontConfig.letterSpacing + 'em';
    }
    var inlineEffectiveWdth = getEffectiveWidth(fontConfig);
    if (inlineEffectiveWdth !== null) {
      cssPropsObject['font-stretch'] = inlineEffectiveWdth + '%';
    }
    var inlineRequestedStyle = getRequestedFontStyle(fontConfig);
    if (inlineRequestedStyle !== null) cssPropsObject['font-style'] = inlineRequestedStyle;

    // All axes in font-variation-settings (bypasses @font-face descriptor clamping)
    var inlineCustomAxes = buildAllAxisSettings(fontConfig);
    if (inlineCustomAxes.length > 0) {
      cssPropsObject['font-variation-settings'] = inlineCustomAxes.join(', ');
    }

    return cssPropsObject;
  }

  async function applyInlineStylesNow(fontConfig, fontType) {
    elementLog(`Applying inline styles for ${fontType}:`, fontConfig.fontName);
    var inlineTimer = createAffoTimer('Inline apply ' + fontType + ' ' + (fontConfig.fontName || ''));
    sharedInlineLastActivityAt = Date.now();

    // Remove this type from shared inline config registry (will be re-added below)
    delete inlineConfigs[fontType];
    // If no types remain, tear down shared observer and timers
    if (Object.keys(inlineConfigs).length === 0) {
      cleanupSharedInlineInfra();
    }

    // For domains with restrictive CSP (like x.com), provide fallback fonts
    var fallbackChain = fontType === 'serif' ? 'serif' : fontType === 'mono' ? 'monospace' : 'sans-serif';

    // Add common system fonts as fallbacks for better compatibility
    if (fontType === 'serif') {
      fallbackChain = 'Georgia, "Times New Roman", Times, serif';
    } else if (fontType === 'mono') {
      fallbackChain = '"Courier New", Courier, monospace';
    } else {
      fallbackChain = 'Arial, Helvetica, sans-serif';
    }

    var cssPropsObject = buildInlineFontProperties(fontConfig, fallbackChain);
    var inlineEffectiveWeight = getRequestedCssWeight(fontConfig);
    var inlineConfig = {
      cssPropsObject: cssPropsObject,
      inlineEffectiveWeight: inlineEffectiveWeight,
      fontConfig: fontConfig,
      expiresAt: Date.now() + 180000 // 3 minutes
    };
    inlineConfig.protection = prepareInlineProtection(cssPropsObject, inlineEffectiveWeight);

    inlineConfig.comparison = prepareInlineComparisons(inlineConfig, fontType);
    inlineConfigs[fontType] = inlineConfig;

    // Apply styles to elements based on font type
    try {
      if (fontType === 'body') {
        // Observe before yielding so streamed text arriving during the first
        // pass is queued behind it instead of falling between snapshots.
        ensureSharedInlineObserver();
        await applyInlineBody(inlineConfig, null, false);
      } else if (fontType === 'serif' || fontType === 'sans' || fontType === 'mono') {
        var applied = await applyTmiProtectionToElements(null, inlineConfig, fontType, false, [document.body]);
        if (inlineConfigs[fontType] !== inlineConfig) return false;
        elementLog('Applied inline styles to ' + applied + ' ' + fontType + ' elements');
      }
    } catch (e) {
      console.error(`[AFFO Content] Error applying inline styles for ${fontType}:`, e);
      return false;
    }
    if (inlineConfigs[fontType] !== inlineConfig) return false;
    if (fontType === 'body') refreshFontSizeScaleObserver();
    else await applyInlineFontSizeScale(inlineConfig, fontType);
    if (inlineConfigs[fontType] !== inlineConfig) return false;
    inlineTimer.mark('style-set', Object.keys(cssPropsObject).length + ' props');

    // Register this type into the shared inline config registry
    inlineConfig.expiresAt = Date.now() + 180000;
    inlineConfigs[fontType] = inlineConfig;

    // Add SPA resilience for x.com and other dynamic sites
    try {
      // Ensure shared MutationObserver exists (created once, handles all types)
      ensureSharedInlineObserver();

      // Re-apply styles on SPA navigations (history API hooks)
      // Uses a single shared handler that iterates all active types
      registerSpaHandler(reapplyPageTypographyAfterNavigation);

      // Ensure shared polling timers are running
      ensureSharedInlinePolling();

      // Re-apply styles when page becomes visible
      registerFocusHandler(resumeInlineStylesOnFocus);

      debugLog(`[AFFO Content] Added shared SPA resilience for ${fontType} fonts on ${currentOrigin} (${Object.keys(inlineConfigs).length} active types)`);

    } catch (e) {
      console.error(`[AFFO Content] Error setting up SPA resilience for ${fontType}:`, e);
    }
    inlineTimer.end();
    return true;
  }

  function getInlineVerificationElements(fontType) {
    var selector = getAffoSelector(fontType);
    var samples = [];
    function addSample(el) {
      if (!el || !el.style || samples.indexOf(el) !== -1) return;
      if (fontType === 'body' && !isInlineBodyTarget(el, selector)) return;
      if (fontType !== 'body' && el.closest && el.closest('h1, h2, h3, h4, h5, h6')) return;
      if (usesHybridInlineTmiSelectors() && fontType !== 'body' && !isHybridInlineTarget(el, fontType, selector)) return;
      samples.push(el);
    }
    try {
      if (fontType === 'body' && !isChatGpt) addSample(document.body);
      addSample(document.querySelector(usesHybridInlineTmiSelectors()
        ? ':is(' + selector + ')[data-affo-protected]' : selector));
      if (document.elementFromPoint) {
        var viewportElement = document.elementFromPoint(
          Math.max(0, Math.floor(window.innerWidth / 2)),
          Math.max(0, Math.floor(window.innerHeight / 2))
        );
        if (viewportElement) {
          if (viewportElement.matches && viewportElement.matches(selector)) addSample(viewportElement);
          if (viewportElement.closest) addSample(viewportElement.closest(selector));
        }
      }
    } catch (_) { }
    return samples;
  }

  function inlineTypographyNeedsRepair(el, cfg, fontType) {
    var comparison = cfg.comparison;
    if (fontType === 'body' && !comparison.normal.length && !comparison.color) return false;
    var wasBold = fontType !== 'body' && cfg.inlineEffectiveWeight !== null &&
      el.getAttribute('data-affo-was-bold') === 'true';
    var records = fontType === 'body' ? bodyInlineRecords(el, cfg) :
      (wasBold ? comparison.bold : comparison.normal);
    for (var i = 0; i < records.length; i++) {
      if (inlinePropertyNeedsRepair(el, records[i])) return true;
    }
    if (el.getAttribute('data-affo-protected') !== 'true') return true;
    if (comparison.fontName !== null && el.getAttribute('data-affo-font-name') !== comparison.fontName) return true;
    if (comparison.color && canApplyAffoTextColor(el) && inlinePropertyNeedsRepair(el, comparison.color)) return true;
    return false;
  }

  function inlineFontSizeNeedsRepair(el, cfg, knownTarget) {
    var scale = cfg.comparison.scale;
    if (!scale || (!knownTarget && !el.matches(scale.selector))) return false;
    var originalSize = Number(el.getAttribute(scale.originalAttr));
    if (!el.hasAttribute(scale.scaledAttr) || !isFinite(originalSize) || originalSize <= 0) {
      // A descendant intentionally inheriting its ancestor's scaled size has
      // no own scale record. Match the scaling writer's no-compounding rule.
      var ancestor = el.parentElement && el.parentElement.closest('[' + scale.scaledAttr + ']');
      if (ancestor) {
        var size = parseFloat(window.getComputedStyle(el).getPropertyValue('font-size'));
        var ancestorSize = parseFloat(window.getComputedStyle(ancestor).getPropertyValue('font-size'));
        if (isFinite(size) && isFinite(ancestorSize) && Math.abs(size - ancestorSize) < 0.05) return false;
      }
      return true;
    }
    var expected = +(originalSize * scale.factor).toFixed(3) + 'px';
    return el.style.getPropertyValue('font-size') !== expected ||
      el.style.getPropertyPriority('font-size') !== 'important';
  }

  function inlineElementNeedsRepair(el, cfg, fontType) {
    if (inlineTypographyNeedsRepair(el, cfg, fontType)) return true;
    // Structural Body targets can supply inherited typography without an
    // independent scale marker. Use the same eligibility as the size writer.
    if (fontType === 'body' && cfg.comparison.scale && !isBodyFontSizeScaleTarget(el)) return false;
    return inlineFontSizeNeedsRepair(el, cfg);
  }

  function inlineTypeNeedsRepair(fontType, cfg) {
    var samples = getInlineVerificationElements(fontType);
    return samples.some(function (el) {
      return inlineElementNeedsRepair(el, cfg, fontType);
    });
  }

  // Re-apply inline styles for all active types (shared SPA/focus handler).
  // Polling uses a small sentinel sample first; full queries and writes happen
  // only when x.com has actually replaced or modified protected styles.
  function reapplyAllInlineStyles(options) {
    if (!(options && options.verifyFirst)) inlineRecoveryFullRequested = true;
    if (inlineRecoveryPromise) return inlineRecoveryPromise;
    inlineRecoveryPromise = (async function () {
      do {
        var full = inlineRecoveryFullRequested;
        inlineRecoveryFullRequested = false;
        await reapplyAllInlineStylesNow({ verifyFirst: !full });
      } while (inlineRecoveryFullRequested);
    })().catch(function (error) {
      debugWarn('[AFFO Content] Inline recovery failed:', error);
    }).finally(function () { inlineRecoveryPromise = null; });
    return inlineRecoveryPromise;
  }

  async function reapplyAllInlineStylesNow(options) {
    var verifyFirst = !!(options && options.verifyFirst);
    var groups = [];
    var tmiTypesToRewalk = [];
    var applications = [];
    for (var ft of (options && options.fontTypes || Object.keys(inlineConfigs))) {
      var cfg = inlineConfigs[ft];
      if (!cfg) continue;
      if (cfg.application) {
        applications.push({ cfg: cfg, fontType: ft, promise: cfg.application });
        continue; // Process ready types now, then verify this type after its Apply.
      }
      if (verifyFirst && !inlineTypeNeedsRepair(ft, cfg)) continue;
      if (ft === 'body') {
        await applyInlineBody(cfg, null, true);
      } else {
        groups.push({ roots: [document.body], cfg: cfg, fontType: ft, repairOnly: true });
      }
    }
    await applyTmiProtectionBatch(groups);
    for (var group of groups) {
      if (!inlineGroupIsCurrent(group)) continue;
      if (!group.candidates && !usesHybridInlineTmiSelectors()) tmiTypesToRewalk.push({ cfg: group.cfg, fontType: group.fontType });
      else await applyInlineFontSizeScale(group.cfg, group.fontType, null, group.scaleVerification);
    }
    // Missing markers must be classified first; they don't delay ready groups.
    if (tmiTypesToRewalk.length) {
      var types = tmiTypesToRewalk.map(function (owner) { return owner.fontType; });
      types.forEach(function (type) {
        elementWalkerCompleted[type] = false;
        elementWalkerRechecksScheduled[type] = false;
      });
      await runElementWalkerAll(types);
      groups = tmiTypesToRewalk.filter(inlineGroupIsCurrent).map(function (owner) {
        return { roots: [document.body], cfg: owner.cfg, fontType: owner.fontType, repairOnly: true };
      });
      await applyTmiProtectionBatch(groups);
      for (group of groups) await applyInlineFontSizeScale(group.cfg, group.fontType, null, group.scaleVerification);
    }
    if (applications.length) {
      await Promise.all(applications.map(function (owner) { return owner.promise; }));
      var completedTypes = applications.filter(inlineGroupIsCurrent).map(function (owner) { return owner.fontType; });
      if (completedTypes.length) await reapplyAllInlineStylesNow({ verifyFirst: verifyFirst, fontTypes: completedTypes });
    }
  }

  function isMeaningfulInlineAddedNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (INLINE_MEANINGFUL_IGNORE_TAGS[node.tagName]) return false;
    if (usesHybridInlineTmiSelectors() && elementHasOwnText(node)) return true;
    if (isInsideTmiPrunedSubtree(node)) return false;
    if (!isInOrContainsChatGptContent(node)) return false;

    // Ignore pure SVG tree additions (icon swaps, etc.) to avoid noisy re-applies.
    if (node.namespaceURI === 'http://www.w3.org/2000/svg') return false;

    try {
      if (node.children && node.children.length >= INLINE_MEANINGFUL_MIN_CHILDREN) {
        return true;
      }
    } catch (_) { }

    try {
      if (directTextHasMinNonWhitespace(node, INLINE_MEANINGFUL_MIN_TEXT)) return true;
    } catch (_) { }

    return false;
  }

  function ensureSharedTmiCssObserver() {
    ensureSharedDomObserver();
  }

  function cleanupSharedTmiCssObserver() {
    maybeCleanupSharedDomObserver();
  }

  // Inline-type consumer now shares the unified DOM observer.
  function ensureSharedInlineObserver() {
    inlineObserverWanted = true;
    ensureSharedDomObserver();
  }

  function stopSharedInlinePolling(reason) {
    if (sharedInlineTimers.length === 0) return;
    sharedInlineTimers.forEach(function (timerId) {
      try { clearTimeout(timerId); clearInterval(timerId); } catch (_) { }
    });
    sharedInlineTimers = [];
    debugLog('[AFFO Content] Stopped shared inline polling' + (reason ? ' (' + reason + ')' : ''));
  }

  function maybeStopSharedInlinePollingForQuietPage() {
    if (Object.keys(inlineConfigs).length === 0) return true;
    if (!sharedInlineLastActivityAt) return false;
    var quietMs = Date.now() - sharedInlineLastActivityAt;
    if (quietMs < INLINE_POLLING_QUIET_STOP_MS) return false;
    stopSharedInlinePolling('quiet for ' + Math.round(quietMs / 1000) + 's');
    return true;
  }

  function pauseInlinePollingWhenHidden() {
    if (document.hidden) stopSharedInlinePolling('page hidden');
  }

  function resumeInlineStylesOnFocus() {
    if (document.hidden) return;
    checkExpiredInlineTypes();
    // Preserve full focus recovery, including elements outside the poller's sentinel sample.
    if (Object.keys(inlineConfigs).length > 0) reapplyAllInlineStyles();
    reapplyFontSizeScalesOnFocus();
    if (inlineObserverWanted) ensureSharedInlinePolling();
  }

  // Set up shared polling timers (frequency ramp: fast → slow → stop)
  function ensureSharedInlinePolling() {
    if (sharedInlineTimers.length > 0) return; // already running
    if (!inlineObserverWanted || Object.keys(inlineConfigs).length === 0) return;
    if (!inlinePollingVisibilityHookInstalled) {
      document.addEventListener('visibilitychange', pauseInlinePollingWhenHidden, true);
      inlinePollingVisibilityHookInstalled = true;
    }

    var isInline = shouldUseInlineApply();
    var initialFrequency = isInline ? 2000 : 5000;
    var laterFrequency = 10000;
    var initialDuration = isInline ? 30000 : 60000;
    var totalDuration = INLINE_POLLING_TOTAL_MS;

    debugLog('[AFFO Content] Starting shared inline monitoring - initial: ' + initialFrequency + 'ms, later: ' + laterFrequency + 'ms');

    var checkCount = 0;
    if (!sharedInlineLastActivityAt) sharedInlineLastActivityAt = Date.now();
    if (!sharedInlineCleanupTimer) {
      sharedInlinePollingStartedAt = Date.now();
      sharedInlineCleanupTimer = setTimeout(function () {
        debugLog('[AFFO Content] Stopped shared style monitoring after ' + (totalDuration / 1000) + ' seconds (' + checkCount + ' total checks)');
        cleanupSharedInlineInfra();
      }, totalDuration);
    }
    // Keep lifecycle expiry and the fast-to-slow ramp on wall-clock time.
    // Hiding/reopening a tab must not grant a fresh monitoring window.
    initialDuration = Math.max(0, initialDuration - (Date.now() - sharedInlinePollingStartedAt));
    if (initialDuration === 0) initialFrequency = laterFrequency;
    if (document.hidden) return;

    // Start monitoring after 1s delay (same as before)
    var monitoringTimer = setTimeout(function () {
      try {
        if (document.hidden) { pauseInlinePollingWhenHidden(); return; }
        var initialInterval = setInterval(function () {
          try {
            if (document.hidden) { pauseInlinePollingWhenHidden(); return; }
            // Check for expired types and remove them
            checkExpiredInlineTypes();
            if (Object.keys(inlineConfigs).length === 0) return;
            if (maybeStopSharedInlinePollingForQuietPage()) return;
            checkCount++;
            reapplyAllInlineStyles({ verifyFirst: true });
            if (checkCount % 10 === 0) {
              debugLog('[AFFO Content] Performed ' + checkCount + ' shared style checks (' + Object.keys(inlineConfigs).length + ' types)');
            }
          } catch (e) {
            debugLog('[AFFO Content] Error in shared frequent style check:', e);
          }
        }, initialFrequency);
        sharedInlineTimers.push(initialInterval);

        // Switch to less frequent monitoring after initial period
        if (initialDuration > 0) {
          var switchTimer = setTimeout(function () {
            if (document.hidden) { pauseInlinePollingWhenHidden(); return; }
            clearInterval(initialInterval);
            debugLog('[AFFO Content] Switching to less frequent shared monitoring');

            var laterInterval = setInterval(function () {
              try {
                if (document.hidden) { pauseInlinePollingWhenHidden(); return; }
                checkExpiredInlineTypes();
                if (Object.keys(inlineConfigs).length === 0) return;
                if (maybeStopSharedInlinePollingForQuietPage()) return;
                checkCount++;
                reapplyAllInlineStyles({ verifyFirst: true });
              } catch (e) {
                debugLog('[AFFO Content] Error in shared periodic style check:', e);
              }
            }, laterFrequency);
            sharedInlineTimers.push(laterInterval);

          }, initialDuration);
          sharedInlineTimers.push(switchTimer);
        }

      } catch (e) {
        debugLog('[AFFO Content] Error setting up shared enhanced monitoring:', e);
      }
    }, 1000);
    sharedInlineTimers.push(monitoringTimer);
  }

  // Remove expired types from the inline config registry
  function checkExpiredInlineTypes() {
    var now = Date.now();
    Object.keys(inlineConfigs).forEach(function (ft) {
      if (inlineConfigs[ft] && inlineConfigs[ft].expiresAt <= now) {
        debugLog('[AFFO Content] Inline config expired for ' + ft);
        delete inlineConfigs[ft];
      }
    });
    if (Object.keys(inlineConfigs).length === 0) {
      cleanupSharedInlineInfra();
    }
  }

  // Tear down all shared inline infrastructure. The unified DOM observer is
  // only disconnected if no other consumer (TMI CSS / font-size scale) needs it.
  function cleanupSharedInlineInfra() {
    inlineObserverWanted = false;
    stopSharedInlinePolling();
    if (sharedInlineCleanupTimer) {
      try { clearTimeout(sharedInlineCleanupTimer); } catch (_) { }
      sharedInlineCleanupTimer = null;
    }
    sharedInlinePollingStartedAt = 0;
    maybeCleanupSharedDomObserver();
  }

  function buildBoldAxisSettings(config, weightOverride) {
    var axes = {};
    if (config && config.variableAxes) {
      Object.entries(config.variableAxes).forEach(function ([axis, value]) {
        if (isFinite(Number(value))) {
          axes[axis] = Number(value);
        }
      });
    }
    axes.wght = Number(weightOverride);
    return Object.entries(axes).map(function ([axis, value]) {
      return '"' + axis + '" ' + value;
    });
  }

  function extractVariationAxes(settingsText) {
    var axes = {};
    if (!settingsText) return axes;
    String(settingsText).replace(/"([^"]+)"\s+([^,]+)/g, function (_, axis, value) {
      axes[axis] = Number(value);
      return _;
    });
    return axes;
  }

  // Shared CSS generation for body and Third Man In modes.
  // Keep selector identity separate from editable declarations. Browser API
  // insertions still need the complete CSS string for exact removal.
  function buildPanelRules(fontConfig, fontType) {
    var rules = [];
    // Preserve independently styled runs. Percentage sizing adds inline font-size,
    // so checking for a style attribute alone would disable priority after scaling.
    var inheritedFamily = ':not([style*="font-family" i],[style*="font:" i])';
    var proseSelector = fontType === 'body'
      ? ':where(p,li,blockquote,:is(p,li,blockquote) :is(span,a,u)' + inheritedFamily + ')'
      : ':where(p,li,blockquote,' + inheritedFamily + ')';
    function add(selector, declarations) {
      rules.push({ selector, declarations, layered: false });
    }
    function addProse(selector, props) {
      if (!props.length) return;
      rules.push({ selector, declarations: props.join(' !important; ') + ' !important', layered: true });
    }

    var customAxes = buildAllAxisSettings(fontConfig);
    var boldAxes = buildBoldAxisSettings(fontConfig, 700);
    var effectiveWeight = getRequestedCssWeight(fontConfig);
    var effectiveWdth = getEffectiveWidth(fontConfig);
    var requestedStyle = getRequestedFontStyle(fontConfig);

    if (fontType === 'body') {
      var bodySelector = getBodyTargetSelector(':not([class*="__whatfont_"])');
      var generalSelector = isChatGpt ? bodySelector : 'body, ' + bodySelector;
      var colorSelector = getBodyTargetSelector(':not([class*="__whatfont_"]):not(a):not(a *):not(:has(a))');
      var weightTarget = getBodyTargetSelector(':not(strong):not(b):not([class*="__whatfont_"])');
      var weightSelector = isChatGpt ? weightTarget : 'body, ' + weightTarget;

      var cssProps = [];
      if (fontConfig.fontName && fontConfig.fontName !== 'undefined') {
        cssProps.push('font-family: "' + fontConfig.fontName + '", serif');
      }
      if (!hasFontSizeScale(fontConfig) && fontConfig.fontSize) cssProps.push('font-size: ' + fontConfig.fontSize + 'px');
      if (fontConfig.lineHeight) cssProps.push('line-height: ' + fontConfig.lineHeight);
      if (fontConfig.fontOpticalSizing) cssProps.push('font-optical-sizing: ' + fontConfig.fontOpticalSizing);
      if (fontConfig.letterSpacing != null) cssProps.push('letter-spacing: ' + fontConfig.letterSpacing + 'em');
      // Registered axes → high-level CSS properties
      if (effectiveWdth !== null) cssProps.push('font-stretch: ' + effectiveWdth + '%');
      if (requestedStyle !== null) cssProps.push('font-style: ' + requestedStyle);
      // All axes in font-variation-settings (bypasses @font-face descriptor clamping)
      if (customAxes.length > 0) {
        cssProps.push('font-variation-settings: ' + customAxes.join(', '));
      }
      if (cssProps.length > 0) {
        addProse(bodySelector + proseSelector, cssProps);
        add(generalSelector, cssProps.join('; '));
      }
      if (fontConfig.fontColor) {
        addProse(colorSelector + proseSelector, ['color: ' + fontConfig.fontColor]);
        add(colorSelector, 'color: ' + fontConfig.fontColor);
      }

      if (effectiveWeight) {
        addProse(weightTarget + proseSelector, ['font-weight: ' + effectiveWeight]);
        var weightRule = 'font-weight: ' + effectiveWeight;
        if (customAxes.length > 0) {
          weightRule += '; font-variation-settings: ' + customAxes.join(', ');
        }
        add(weightSelector, weightRule);
        // Bold override — font-weight only; stretch/style inherit from parent
        var boldRule = 'font-weight: 700';
        if (boldAxes.length > 0) {
          boldRule += '; font-variation-settings: ' + boldAxes.join(', ');
        }
        add(joinDropCapExcludedSelectors([
          getBodySemanticSelector('strong'),
          getBodySemanticSelector('b')
        ]), boldRule);
      }
    } else if (fontType === 'serif' || fontType === 'sans' || fontType === 'mono') {
      var generic = fontType === 'serif' ? 'serif' : fontType === 'mono' ? 'monospace' : 'sans-serif';

      var prose = appendTmiTextExclude(proseSelector + '[data-affo-font-type="' + fontType + '"]');

      // Comprehensive rule for non-bold marked elements
      var nonBoldProps = [];
      if (fontConfig.fontName && fontConfig.fontName !== 'undefined') {
        nonBoldProps.push('font-family: "' + fontConfig.fontName + '", ' + generic);
      }
      if (effectiveWeight) {
        nonBoldProps.push('font-weight: ' + effectiveWeight);
      }
      // Registered axes → high-level CSS properties
      if (effectiveWdth !== null) nonBoldProps.push('font-stretch: ' + effectiveWdth + '%');
      if (requestedStyle !== null) nonBoldProps.push('font-style: ' + requestedStyle);
      // All axes in font-variation-settings (bypasses @font-face descriptor clamping)
      if (customAxes.length > 0) {
        nonBoldProps.push('font-variation-settings: ' + customAxes.join(', '));
      }
      if (nonBoldProps.length > 0) {
        addProse(prose + ':not([data-affo-was-bold="true"])', nonBoldProps);
        add(appendTmiTextExclude('[data-affo-font-type="' + fontType + '"]:not([data-affo-was-bold="true"])'), nonBoldProps.join('; '));
      }

      // Bold rule — font-weight 700; stretch/style inherit from parent
      if ((fontConfig.fontName && fontConfig.fontName !== 'undefined') || effectiveWeight) {
        var boldProps = [];
        if (fontConfig.fontName && fontConfig.fontName !== 'undefined') {
          boldProps.push('font-family: "' + fontConfig.fontName + '", ' + generic);
        }
        boldProps.push('font-weight: 700');
        if (boldAxes.length > 0) {
          boldProps.push('font-variation-settings: ' + boldAxes.join(', '));
        }
        var tmiBoldSelector = joinTmiTextExcludedSelectors([
          '[data-affo-font-type="' + fontType + '"][data-affo-was-bold="true"]'
        ]);
        addProse(prose + '[data-affo-was-bold="true"]', boldProps);
        add(tmiBoldSelector, boldProps.join('; '));
      }

      // Other properties apply to body text elements
      var otherProps = [];
      if (!hasFontSizeScale(fontConfig) && fontConfig.fontSize) otherProps.push('font-size: ' + fontConfig.fontSize + 'px');
      if (fontConfig.lineHeight) otherProps.push('line-height: ' + fontConfig.lineHeight);
      if (fontConfig.fontOpticalSizing) otherProps.push('font-optical-sizing: ' + fontConfig.fontOpticalSizing);
      if (fontConfig.letterSpacing != null) otherProps.push('letter-spacing: ' + fontConfig.letterSpacing + 'em');
      if (otherProps.length > 0) {
        // Keep sizing within the same text tags used for percentage scaling.
        addProse(prose + ':where(div,blockquote,p,span,a:not(.footnote-anchor),em,i,td,th,li)', otherProps);
        add(getThirdManInTextSelector(fontType), otherProps.join('; '));
      }
      if (fontConfig.fontColor) {
        addProse(appendAnchorColorExclude(prose + ':where(div,blockquote,p,span,em,i,td,th,li)'), ['color: ' + fontConfig.fontColor]);
        add(getThirdManInColorSelector(fontType), 'color: ' + fontConfig.fontColor);
      }
    }

    return rules;
  }

  var HYBRID_GUARD = ':not([data-affo-guard]):not([data-affo-guard] *)';

  function isHybridInlineTarget(el, fontType, selector) {
    if (fontType === 'mono' || elementHasOwnText(el)) return true;
    // Skip structural wrappers whose children are independently targeted.
    // Keep wrappers around other HTML elements: their text may need inherited
    // typography (for example, a plain link without role/data-testid).
    for (var i = 0; i < el.children.length; i++) {
      var child = el.children[i];
      if (INLINE_MEANINGFUL_IGNORE_TAGS[child.tagName] ||
        child.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
        child.hasAttribute('data-affo-guard')) continue;
      if (!child.matches(selector)) return true;
    }
    return false;
  }

  function filterInlineTmiTargets(fontType, elements) {
    var list = Array.prototype.slice.call(elements || []);
    if (!usesHybridInlineTmiSelectors() || fontType === 'body') return list;
    var selector = getAffoSelector(fontType);
    return list.filter(function (el) { return isHybridInlineTarget(el, fontType, selector); });
  }

  function addHybridGuard(sel) {
    return ':is(' + sel + ')' + HYBRID_GUARD + AFFO_SPECIAL_EXCLUDE;
  }

  var hybridSelectors = isXCom ? {
    sans: addHybridGuard('div[data-testid], span[data-testid], a[data-testid], button[data-testid], div[role], span[role], a[role], button[role], p, div:not([class*="icon"]):not([class*="svg"]), span:not([class*="icon"]):not([class*="svg"])'),
    serif: addHybridGuard('div[data-testid*="tweet"] span, div[data-testid*="text"] span, article span, p, blockquote, div[role="article"] span'),
    mono: addHybridGuard('code, pre, span[style*="font-family"][style*="mono"], div[style*="font-family"][style*="mono"]')
  } : null;

  function getHybridSelector(fontType) {
    if (hybridSelectors[fontType]) {
      // Resolve overlap from the saved panels, independent of font readiness
      // and polling order. Use the same ownership for scaling and recovery.
      var selector = hybridSelectors[fontType];
      var entry = lastReappliedEntry;
      if (!entry || fontType === 'mono' || !shouldUseInlineApply()) return selector;
      var reserved = [];
      if (hasMeaningfulFontConfig(entry.mono)) reserved.push(hybridSelectors.mono, 'code *', 'pre *');
      if (fontType === 'sans' && hasMeaningfulFontConfig(entry.serif)) reserved.push(hybridSelectors.serif);
      return reserved.length ? ':is(' + selector + '):not(' + reserved.join(', ') + ')' : selector;
    }
    // Fallback to marked elements
    return `[data-affo-font-type="${fontType}"]`;
  }

  // Track fonts currently being loaded to prevent duplicate concurrent loads
  var fontsCurrentlyLoading = Object.create(null);
  const pageFonts = new Map();
  const appliedFamilies = new Map();
  const preparingFamilies = new Map();
  let cleanupTimer;

  // Collect after swaps settle. Keep the previous face until the replacement
  // has actually applied, plus every other panel and resolved Line Change rule.
  function scheduleFontCleanup() {
    if (!pageFonts.size || cleanupTimer) return;
    cleanupTimer = setTimeout(function () {
      cleanupTimer = null;
      const active = new Set(globalThis.AFFOLineChange.activeFamilies);
      for (const name of appliedFamilies.values()) active.add(name);
      for (const pending of preparingFamilies.values()) active.add(pending.name);
      for (const type of ['body', 'serif', 'sans', 'mono']) {
        active.add(lastReappliedEntry?.[type]?.fontName);
        active.add(inlineConfigs[type]?.fontConfig?.fontName);
      }
      for (const [name, resource] of pageFonts) {
        if (active.has(name) || fontsCurrentlyLoading[name]) continue;
        stopLazyGoogleSubsetObserver(name, 'unused family');
        resource.style?.remove();
        for (const { face, loaded, key } of resource.faces) {
          document.fonts.delete(face);
          delete loaded[key];
        }
        for (const key of resource.readyKeys) delete configuredFontReadyPromises[key];
        pageFonts.delete(name);
      }
    }, 1000);
  }

  function clearAppliedFamilies() {
    globalThis.AFFOTextProtection.setActive('panels', false);
    appliedFamilies.clear();
    scheduleFontCleanup();
  }

  // The popup prepares a face before committing the storage change. Expire
  // abandoned preparations even if the popup closes during a swap.
  function preparePageFont(config, type) {
    const previous = preparingFamilies.get(type);
    if (previous) clearTimeout(previous.timer);
    const pending = { name: config.fontName };
    preparingFamilies.set(type, pending);
    pending.timer = setTimeout(() => {
      preparingFamilies.delete(type);
      scheduleFontCleanup();
    }, PREPARED_FONT_SWAP_TTL_MS);
    scheduleFontCleanup();
    return waitForConfiguredFontReady(config, type);
  }

  async function registerPageFace(name, face, loaded, key) {
    await face.load();
    const resource = pageFonts.get(name);
    if (!resource) return; // A deferred subset finished after retirement.
    document.fonts.add(face);
    loaded[key] = true;
    resource.faces.push({ face, loaded, key });
  }


  // Family is already the pageFonts key. Only these settings affect which
  // files the loader selects. Presentation changes still update LC styles.
  function lineFaceKey(config) {
    return [
      getRequestedCssWeight(config) ?? 400,
      getWantedGoogleFontStyle(config),
      shouldTreatFontConfigAsLocal(config),
      shouldUseFontFaceOnly()
    ].join('|');
  }

  function invalidateFontReuse(fontName) {
    const resource = pageFonts.get(fontName);
    if (resource) {
      resource.lineKey = null;
      resource.variableFace = null;
    }
  }

  function loadFont(fontConfig, fontType, refresh = false) {
    var fontName = fontConfig.fontName;
    if (!fontName) return Promise.resolve();

    if (!pageFonts.has(fontName)) pageFonts.set(fontName, { faces: [], readyKeys: new Set() });

    const resource = pageFonts.get(fontName);
    const key = fontType === 'line-change' ? lineFaceKey(fontConfig) : null;
    const pending = fontsCurrentlyLoading[fontName];
    if (pending) {
      if (!key || resource.lineKey === key) return pending;
      // A different weight/style may have been selected during the fetch.
      // Only replay targets still present after rapid slider changes.
      return pending.then(() => {
        if (globalThis.AFFOLineChange.hasTarget(fontConfig)) return loadFont(fontConfig, fontType);
      });
    }
    if (key && !refresh && resource.lineKey === key) return Promise.resolve();
    resource.lineKey = key;
    resource.variableFace = null;

    // Create the loading promise and track it
    var loadingPromise = browser.runtime.sendMessage({ type: 'affoCatalogFamily', fontName }).then(function (entry) {
      debugLog(`[AFFO Content] Loading font ${fontName} for ${fontType}, FontFace-only:`, shouldUseFontFaceOnly());
      var fontFaceRule = entry && entry.rule;

      debugLog(`[AFFO Content] Font config for ${fontName}:`, {
        fontName: fontConfig.fontName,
        isCustomFont: !!fontFaceRule,
        fontFaceRuleLength: fontFaceRule ? fontFaceRule.length : 0,
        otherKeys: Object.keys(fontConfig).filter(function (k) { return k !== 'fontName'; })
      });

      // If font has custom @font-face rule (non-Google font), handle it
      if (fontFaceRule) {
        debugLog(`[AFFO Content] Handling custom font ${fontName}`);

        if (shouldUseFontFaceOnly()) {
          // On FontFace-only domains, download and load custom fonts via FontFace API
          debugLog(`[AFFO Content] Loading custom font ${fontName} via FontFace API for CSP bypass`);
          return tryCustomFontFaceAPI(fontName, fontFaceRule, fontConfig);
        } else {
          // On standard domains, inject @font-face CSS
          debugLog(`[AFFO Content] Injecting custom @font-face for ${fontName}`);
          var fontFaceStyleId = 'affo-fontface-' + fontName.replace(/\s+/g, '-').toLowerCase();
          if (!document.getElementById(fontFaceStyleId)) {
            var fontFaceStyle = document.createElement('style');
            fontFaceStyle.id = fontFaceStyleId;
            fontFaceStyle.textContent = fontFaceRule;
            document.head.appendChild(fontFaceStyle);
            pageFonts.get(fontName).style = fontFaceStyle;
          }
          return true;
        }
      }
      // User-managed local desktop fonts are already available to the browser.
      // Do not resolve/fetch Google CSS for these names.
      else if (shouldTreatFontConfigAsLocal(fontConfig)) {
        debugLog(`[AFFO Content] Using local desktop font ${fontName}`);
        return true;
      }
      // Load Google fonts through background-fetched binary FontFace objects on
      // every domain. Page-level CSS links can hold Firefox's load lifecycle
      // open, while page-injected @font-face URLs remain subject to site CSP.
      else {
        return tryFontFaceAPI(fontConfig);
      }
    }).catch(function (e) {
      debugLog(`[AFFO Content] Error loading font ${fontName}:`, e);
      return Promise.resolve();
    });

    fontsCurrentlyLoading[fontName] = loadingPromise;
    loadingPromise.then(function (result) {
      // Failed or partial loads must be retried on the next edit.
      if (result !== true && !(Array.isArray(result) && result.length && result.every(isFontLoadSuccess))) {
        resource.lineKey = null;
      }
      delete fontsCurrentlyLoading[fontName];
      scheduleFontCleanup();
    });

    return loadingPromise;
  }

  globalThis.AFFOLineChange.connect({ loadFont, scheduleFontCleanup, buildInlineFontProperties, shouldUseInlineApply }, startupSettings);

  var configuredFontReadyPromises = {};
  var preparedFontSwapAnchors = {};
  var FONT_FACE_READY_TIMEOUT_MS = 20000;
  var FONT_APPLY_FAIL_OPEN_TIMEOUT_MS = 5000;
  var PREPARED_FONT_SWAP_TTL_MS = 30000;

  function getFontReadinessSample() {
    try {
      var codePoints = Array.from(collectNeededCodePoints()).slice(0, 512);
      if (codePoints.length > 0) {
        return 'BESbswy 0123456789 ' + codePoints.map(function (codePoint) {
          return String.fromCodePoint(codePoint);
        }).join('');
      }
    } catch (_) { }
    return 'BESbswy 0123456789';
  }

  function waitForDocumentFontFaces(fontConfig) {
    if (!fontConfig || !fontConfig.fontName || shouldTreatFontConfigAsLocal(fontConfig)) {
      return Promise.resolve();
    }
    if (!document.fonts || typeof document.fonts.load !== 'function') {
      return Promise.reject(new Error('CSS Font Loading API is unavailable'));
    }

    var descriptors = AFFOFontSwapUtils.buildFontLoadDescriptors(fontConfig);
    var sample = getFontReadinessSample();
    var loadPromise = Promise.all(descriptors.map(function (descriptor) {
      return document.fonts.load(descriptor, sample);
    })).then(function (loadedFaces) {
      if (!loadedFaces[0] || loadedFaces[0].length === 0) {
        throw new Error('Configured font face was not available for ' + fontConfig.fontName);
      }
    });

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timeoutId = setTimeout(function () {
        finish(new Error('Timed out loading font faces for ' + fontConfig.fontName));
      }, FONT_FACE_READY_TIMEOUT_MS);

      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        if (error) reject(error);
        else resolve();
      }

      loadPromise.then(function () { finish(); }).catch(finish);
    });
  }

  // Only alias weights when every subset for this style uses the same
  // variable range, including the supplemental bold face.
  function sharedGoogleWeightRange(entries, config) {
    const style = getWantedGoogleFontStyle(config);
    const matching = entries.filter(entry => entry.style === style);
    const range = matching[0]?.weightInfo;
    const weight = getRequestedCssWeight(config) ?? 400;
    if (!range || range.min >= range.max || range.min > Math.min(weight, 700) ||
        range.max < Math.max(weight, 700) || !matching.every(entry =>
          entry.weightInfo?.min === range.min && entry.weightInfo.max === range.max)) return null;
    return { style, weight, min: range.min, max: range.max };
  }

  function getConfiguredFontReadyKey(fontConfig) {
    const descriptors = AFFOFontSwapUtils.buildFontLoadDescriptors(fontConfig);
    return [
      fontConfig.fontName,
      getWantedGoogleFontStyle(fontConfig),
      descriptors.join('|'),
      shouldUseFontFaceOnly() ? 'fontface' : 'stylesheet',
      shouldTreatFontConfigAsLocal(fontConfig) ? 'local' : 'remote'
    ].join('::');
  }

  function waitForConfiguredFontReady(fontConfig, fontType) {
    if (!fontConfig || !fontConfig.fontName || String(fontConfig.fontName).toLowerCase() === 'default') {
      return Promise.resolve();
    }
    if (shouldTreatFontConfigAsLocal(fontConfig)) return Promise.resolve();

    // Only readiness is shared. Swap anchors and applied panel state remain
    // independent even when Serif and Sans request the same face.
    var key = getConfiguredFontReadyKey(fontConfig);
    if (configuredFontReadyPromises[key]) return configuredFontReadyPromises[key];
    const variable = pageFonts.get(fontConfig.fontName)?.variableFace;
    const weight = getRequestedCssWeight(fontConfig) ?? 400;
    if (variable && variable.style === getWantedGoogleFontStyle(fontConfig) &&
        weight >= variable.min && weight <= variable.max) {
      const sharedKey = getConfiguredFontReadyKey({ ...fontConfig, fontWeight: variable.weight });
      if (configuredFontReadyPromises[sharedKey]) return configuredFontReadyPromises[sharedKey];
    }

    const pending = fontsCurrentlyLoading[fontConfig.fontName];
    if (pending) {
      // Recheck coverage after the first load. A different static weight or
      // italic face must not inherit the first request's completion.
      return pending.then(() => waitForConfiguredFontReady(fontConfig, fontType));
    }

    var readyPromise = loadFont(fontConfig, fontType).then(function () {
      return waitForDocumentFontFaces(fontConfig);
    }).then(function () {
      debugLog('[AFFO Content] Font ready for stable swap:', fontConfig.fontName, fontType);
    }).catch(function (error) {
      delete configuredFontReadyPromises[key];
      throw error;
    });

    pageFonts.get(fontConfig.fontName).readyKeys.add(key);
    configuredFontReadyPromises[key] = readyPromise;
    return readyPromise;
  }

  function capturePreparedFontSwapAnchor(fontType) {
    globalThis.AFFOTextProtection.prepare();
    var snapshot = AFFOFontSwapUtils.captureViewportAnchor(document, window);
    preparedFontSwapAnchors[fontType] = {
      snapshot: snapshot,
      createdAt: Date.now()
    };
    return snapshot;
  }

  function getPreparedFontSwapAnchor(fontType) {
    var prepared = preparedFontSwapAnchors[fontType];
    if (!prepared) return null;
    if (Date.now() - prepared.createdAt > PREPARED_FONT_SWAP_TTL_MS) {
      delete preparedFontSwapAnchors[fontType];
      return null;
    }
    return prepared.snapshot;
  }

  async function restorePreparedFontSwapAnchor(fontType) {
    // Config replacement can occur while a previous application is yielding.
    while (inlineConfigs[fontType] && inlineConfigs[fontType].application) {
      await inlineConfigs[fontType].application;
    }
    var snapshot = getPreparedFontSwapAnchor(fontType);
    delete preparedFontSwapAnchors[fontType];
    return AFFOFontSwapUtils.restoreViewportAnchorAfterLayout(snapshot, window);
  }

  function parseFontFaceWeightDescriptor(block) {
    var weightMatch = String(block || '').match(/font-weight:\s*([^;]+);/i);
    var rawWeight = weightMatch ? weightMatch[1].trim() : '400';
    var normalized = rawWeight.toLowerCase();

    if (normalized === 'normal') {
      return { descriptor: '400', min: 400, max: 400 };
    }
    if (normalized === 'bold') {
      return { descriptor: '700', min: 700, max: 700 };
    }

    var numericWeights = rawWeight.match(/\d+/g);
    if (!numericWeights || numericWeights.length === 0) {
      return { descriptor: '400', min: 400, max: 400 };
    }

    var minWeight = Number(numericWeights[0]);
    var maxWeight = Number(numericWeights[numericWeights.length > 1 ? 1 : 0]);
    if (!isFinite(minWeight) || !isFinite(maxWeight)) {
      return { descriptor: '400', min: 400, max: 400 };
    }

    if (maxWeight < minWeight) {
      var tmp = minWeight;
      minWeight = maxWeight;
      maxWeight = tmp;
    }

    return {
      descriptor: numericWeights.length > 1 ? (minWeight + ' ' + maxWeight) : String(minWeight),
      min: minWeight,
      max: maxWeight
    };
  }

  function parseFontFaceSimpleDescriptor(block, propertyName) {
    var re = new RegExp(propertyName + '\\s*:\\s*([^;]+);', 'i');
    var match = String(block || '').match(re);
    return match ? match[1].trim() : '';
  }

  function parseFontFaceStyleDescriptor(block) {
    var style = parseFontFaceSimpleDescriptor(block, 'font-style').toLowerCase();
    return style || 'normal';
  }

  function shouldLoadCustomFontFaceBlock(weightInfo, fontConfig) {
    if (!weightInfo || !fontConfig) return true;

    var wantedWeights = [];
    var effectiveWeight = getRequestedCssWeight(fontConfig);
    wantedWeights.push(effectiveWeight != null ? effectiveWeight : 400);
    wantedWeights.push(700); // keep bold descendants fast and correct

    return wantedWeights.some(function (weight) {
      return weight >= weightInfo.min && weight <= weightInfo.max;
    });
  }

  function getWantedGoogleFontStyle(fontConfig) {
    var effectiveItalic = getEffectiveItalic(fontConfig || {});
    return effectiveItalic !== null && effectiveItalic >= 1 ? 'italic' : 'normal';
  }

  function shouldLoadGoogleFontFaceEntry(entry, fontConfig) {
    if (!entry) return false;
    if (!shouldLoadCustomFontFaceBlock(entry.weightInfo, fontConfig)) return false;

    var wantedStyle = getWantedGoogleFontStyle(fontConfig);
    var entryStyle = entry.style || 'normal';
    if (entryStyle === wantedStyle) return true;

    // Oblique descriptors are uncommon in Google Fonts CSS, but if present they
    // are the closest match for AFFO's slant control.
    return wantedStyle === 'italic' && entryStyle.indexOf('oblique') === 0;
  }

  function filterGoogleFontFaceEntriesForConfig(entries, fontConfig) {
    if (!entries || entries.length === 0) return [];

    var matchingStyleAndWeight = entries.filter(function (entry) {
      return shouldLoadGoogleFontFaceEntry(entry, fontConfig);
    });
    if (matchingStyleAndWeight.length > 0) return matchingStyleAndWeight;

    var matchingWeight = entries.filter(function (entry) {
      return shouldLoadCustomFontFaceBlock(entry.weightInfo, fontConfig);
    });
    return matchingWeight.length > 0 ? matchingWeight : entries;
  }

  function buildFontFaceDescriptors(entry) {
    var descriptors = {
      display: 'swap'
    };
    if (entry && entry.weightInfo && entry.weightInfo.descriptor) {
      descriptors.weight = entry.weightInfo.descriptor;
    }
    if (entry && entry.style) {
      descriptors.style = entry.style;
    }
    if (entry && entry.unicodeRange) {
      descriptors.unicodeRange = entry.unicodeRange;
    }
    if (entry && entry.stretch) {
      descriptors.stretch = entry.stretch;
    }
    return descriptors;
  }

  function buildDescriptorMapByUrl(entries) {
    var byUrl = {};
    (entries || []).forEach(function (entry) {
      if (entry && entry.url && !byUrl[entry.url]) {
        byUrl[entry.url] = buildFontFaceDescriptors(entry);
      }
    });
    return byUrl;
  }

  var loadedGoogleFontFaceKeys = {};
  var loadingGoogleFontFaceKeys = {};
  var queuedGoogleFontFaceKeys = {};
  var loadedCustomFontFaceKeys = {};
  var loadingCustomFontFaceKeys = {};
  var queuedCustomFontFaceKeys = {};
  var lazyGoogleSubsetObservers = {}; // fontName → { check, timeoutId }
  var sharedLazySubsetObserver = null;
  var sharedLazySubsetTimer = null;
  var pendingLazySubsetRoots = new Set();

  function ensureLazyGoogleSubsetObserver() {
    if (sharedLazySubsetObserver) return;
    sharedLazySubsetObserver = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        if (mutation.type === 'characterData') {
          pendingLazySubsetRoots.add(mutation.target);
        } else {
          Array.prototype.forEach.call(mutation.addedNodes || [], function (node) {
            if (node.nodeType === 3 || (node.nodeType === 1 && !INLINE_MEANINGFUL_IGNORE_TAGS[node.tagName])) {
              pendingLazySubsetRoots.add(node);
            }
          });
        }
      });
      if (!pendingLazySubsetRoots.size || sharedLazySubsetTimer) return;
      // A bounded window keeps continuous timeline updates from starving work.
      sharedLazySubsetTimer = setTimeout(function () {
        sharedLazySubsetTimer = null;
        var live = new Set(Array.from(pendingLazySubsetRoots).filter(function (node) {
          return document.contains(node);
        }));
        pendingLazySubsetRoots.clear();
        var roots = Array.from(live).filter(function (node) {
          for (var parent = node.parentElement; parent; parent = parent.parentElement) {
            if (live.has(parent)) return false;
          }
          return true;
        });
        if (!roots.length) return;
        // Each changed subtree is scanned once, regardless of active fonts.
        var needed = scanNeededCodePoints(roots);
        if (!needed.size) return;
        Object.keys(lazyGoogleSubsetObservers).forEach(function (fontName) {
          var record = lazyGoogleSubsetObservers[fontName];
          if (record) record.check(needed);
        });
      }, FONTFACE_LAZY_SUBSET_DEBOUNCE_MS);
    });
    sharedLazySubsetObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function stopLazyGoogleSubsetObserver(fontName, reason) {
    var record = lazyGoogleSubsetObservers[fontName];
    if (!record) return;
    if (record.timeoutId) clearTimeout(record.timeoutId);
    delete lazyGoogleSubsetObservers[fontName];
    if (Object.keys(lazyGoogleSubsetObservers).length === 0) {
      if (sharedLazySubsetObserver) sharedLazySubsetObserver.disconnect();
      if (sharedLazySubsetTimer) clearTimeout(sharedLazySubsetTimer);
      sharedLazySubsetObserver = null;
      sharedLazySubsetTimer = null;
      pendingLazySubsetRoots.clear();
    }
    debugLog('[AFFO Content] Stopped lazy Google subset observer for ' + fontName + (reason ? ' (' + reason + ')' : ''));
  }

  function getGoogleFontFaceLoadKey(fontName, descriptors) {
    var desc = descriptors || {};
    return [
      String(fontName || ''),
      desc.weight || '400',
      desc.style || 'normal',
      desc.stretch || 'normal',
      desc.unicodeRange || 'U+0-10FFFF'
    ].join('|');
  }

  function getCustomFontFaceLoadKey(fontName, descriptors, index) {
    return getGoogleFontFaceLoadKey(fontName, descriptors) + '|' + index;
  }

  function buildCustomFontFaceDescriptors(block) {
    var unicodeRange = parseFontFaceSimpleDescriptor(block, 'unicode-range');
    return buildFontFaceDescriptors({
      weightInfo: parseFontFaceWeightDescriptor(block),
      style: parseFontFaceStyleDescriptor(block),
      unicodeRange: unicodeRange,
      stretch: parseFontFaceSimpleDescriptor(block, 'font-stretch')
    });
  }

  function getDataUrlFontFormat(fontUrl) {
    var format = AFFOFontFaceUtils.getFontFormat(fontUrl);
    return format ? format.toUpperCase() : 'font';
  }

  function decodeBase64DataUrl(fontUrl) {
    var value = String(fontUrl || '');
    var commaIndex = value.indexOf(',');
    if (commaIndex === -1) return null;
    var header = value.slice(0, commaIndex);
    if (!/;base64/i.test(header)) return null;
    var base64Data = value.slice(commaIndex + 1).replace(/\s+/g, '');
    if (!base64Data) return null;

    return AFFOMessaging.decodeBinaryResponseData(base64Data);
  }

  function tryCustomFontFaceAPI(fontName, fontFaceRule, fontConfig) {
    if (!window.FontFace || !document.fonts) {
      debugLog(`[AFFO Content] FontFace API not supported for custom font ${fontName}`);
      return Promise.resolve();
    }

    try {
      var customTimer = createAffoTimer('Custom FontFace ' + fontName);
      debugLog(`[AFFO Content] Parsing custom @font-face rule for ${fontName}`);

      // Parse @font-face rule to extract WOFF2 URLs and font descriptors
      var fontFaceBlocks = fontFaceRule.split('@font-face')
        .filter(function (block) { return block.trim().length > 0; })
        .map(function (block) { return '@font-face' + block; });
      var selectedFontFaceBlocks = fontFaceBlocks.filter(function (block) {
        return shouldLoadCustomFontFaceBlock(parseFontFaceWeightDescriptor(block), fontConfig);
      });
      if (selectedFontFaceBlocks.length === 0) {
        selectedFontFaceBlocks = fontFaceBlocks;
      }

      debugLog(`[AFFO Content] Found ${fontFaceBlocks.length} @font-face blocks for ${fontName}, loading ${selectedFontFaceBlocks.length}`);
      customTimer.mark('parse', selectedFontFaceBlocks.length + '/' + fontFaceBlocks.length + ' blocks selected');

      var customFontFaceJobs = selectedFontFaceBlocks.map(function (block, index) {
        var sources = AFFOFontFaceUtils.extractFontFaceSources(block).filter(function (candidate) {
          return candidate.supported;
        });
        var source = sources[0];
        if (!source) {
          debugLog(`[AFFO Content] No URL found in @font-face block ${index + 1} for ${fontName}`);
          return null;
        }

        var descriptors = buildCustomFontFaceDescriptors(block);
        var loadKey = getCustomFontFaceLoadKey(fontName, descriptors, index);
        return {
          index: index,
          fontUrl: source.url,
          fontFormat: source.format,
          fontSources: sources,
          sourceIndex: 0,
          descriptors: descriptors,
          loadKey: loadKey
        };
      }).filter(Boolean);

      if (customFontFaceJobs.length === 0) {
        customTimer.end('(no font URLs)');
        return Promise.resolve();
      }

      function notifyCustomFontLoaded(successCount) {
        // On X the normal apply already waits for the face. Late/deferred
        // variants join document.fonts and render under the same family.
        if (isXCom || !shouldUseInlineApply() || successCount <= 0) return;
        debugLog(`[AFFO Content] Custom font ${fontName} loaded (${successCount} variants), triggering inline style re-application`);

        // Check if fonts are actually available in document.fonts
        try {
          document.fonts.ready.then(function () {
            debugLog(`[AFFO Content] document.fonts.ready confirmed for ${fontName}`);

            // Additional check to see if font is loaded
            var testElement = document.createElement('span');
            testElement.style.fontFamily = `"${fontName}", monospace`;
            testElement.style.position = 'absolute';
            testElement.style.left = '-9999px';
            testElement.textContent = 'test';
            document.body.appendChild(testElement);

            var computedFont = window.getComputedStyle(testElement).fontFamily;
            document.body.removeChild(testElement);

            debugLog(`[AFFO Content] Font availability test for ${fontName}: computed font =`, computedFont);

            // Delay to ensure fonts are fully available
            setTimeout(function () {
              try {
                // Re-trigger inline styles application for the loaded custom font
                document.dispatchEvent(new CustomEvent('affo-custom-font-loaded', {
                  detail: { fontName: fontName }
                }));
              } catch (e) {
                debugLog(`[AFFO Content] Error dispatching custom font loaded event:`, e);
              }
            }, 200);
          });
        } catch (e) {
          debugLog(`[AFFO Content] Error with document.fonts.ready:`, e);
          // Fallback to simple timeout
          setTimeout(function () {
            try {
              document.dispatchEvent(new CustomEvent('affo-custom-font-loaded', {
                detail: { fontName: fontName }
              }));
            } catch (e) {
              debugLog(`[AFFO Content] Error dispatching custom font loaded event:`, e);
            }
          }, 300);
        }
      }

      function loadCustomFontFaceJob(job) {
        var index = job.index;
        var sourceIndex = Number(job.sourceIndex) || 0;
        var fontSources = Array.isArray(job.fontSources) ? job.fontSources : [];
        var source = fontSources[sourceIndex] || {
          url: job.fontUrl,
          format: job.fontFormat
        };
        var fontUrl = source.url;
        var declaredFontFormat = source.format;
        var descriptors = job.descriptors;
        var loadKey = job.loadKey;
        var variantLabel = (index + 1) + '/' + customFontFaceJobs.length;
        var variantTimer = createAffoTimer('Custom FontFace ' + fontName + ' variant ' + (index + 1));

        if (!pageFonts.has(fontName)) {
          delete queuedCustomFontFaceKeys[loadKey];
          return Promise.resolve({ ok: false, byteLength: 0 });
        }
        if (loadedCustomFontFaceKeys[loadKey]) {
          debugLog(`[AFFO Content] Custom FontFace already loaded for ${fontName} variant ${index + 1}, skipping`);
          variantTimer.end('(already loaded)');
          return Promise.resolve({ ok: true, byteLength: 0, skipped: true });
        }
        if (loadingCustomFontFaceKeys[loadKey]) {
          debugLog(`[AFFO Content] Custom FontFace already loading for ${fontName} variant ${index + 1}, skipping duplicate request`);
          variantTimer.end('(already loading)');
          return Promise.resolve({ ok: true, byteLength: 0, skipped: true });
        }
        delete queuedCustomFontFaceKeys[loadKey];
        loadingCustomFontFaceKeys[loadKey] = true;

        function finishCustomFontSource(result) {
          delete loadingCustomFontFaceKeys[loadKey];
          if ((result && result.ok) || sourceIndex + 1 >= fontSources.length) return result;
          var nextSource = fontSources[sourceIndex + 1];
          debugLog(`[AFFO Content] Trying fallback ${nextSource.format || 'font'} source for ${fontName} variant ${index + 1}: ${nextSource.url}`);
          return loadCustomFontFaceJob(Object.assign({}, job, {
            fontUrl: nextSource.url,
            fontFormat: nextSource.format,
            sourceIndex: sourceIndex + 1
          }));
        }

        debugLog(`[AFFO Content] Font descriptors ${index + 1}:`, descriptors);

        // Handle data: URLs (for AP fonts and other base64-embedded fonts)
        if (/^data:/i.test(fontUrl)) {
          var fontFormat = getDataUrlFontFormat(fontUrl);
          debugLog(`[AFFO Content] Found ${fontFormat} data: URL ${index + 1} for ${fontName}`);

          try {
            var arrayBuffer = decodeBase64DataUrl(fontUrl);
            if (!arrayBuffer) {
              debugLog(`[AFFO Content] Invalid data: URL format for ${fontName} variant ${index + 1}`);
              variantTimer.end('(invalid data URL)');
              return Promise.resolve(finishCustomFontSource({ ok: false, byteLength: 0 }));
            }

            debugLog(`[AFFO Content] Decoded data: URL for ${fontName} variant ${index + 1} (${arrayBuffer.byteLength} bytes)`);
            variantTimer.mark('decoded', arrayBuffer.byteLength + ' bytes');

            // Create FontFace with ArrayBuffer and descriptors
            var fontFace = new FontFace(fontName, arrayBuffer, descriptors);
            return registerPageFace(fontName, fontFace, loadedCustomFontFaceKeys, loadKey).then(function () {
              debugLog(`[AFFO Content] Custom FontFace API successful for ${fontName} data: URL variant ${index + 1}`);
              variantTimer.end('(data URL loaded)');
              return { ok: true, byteLength: arrayBuffer.byteLength };
            }).catch(function (e) {
              debugLog(`[AFFO Content] Custom FontFace API failed for ${fontName} data: URL variant ${index + 1}:`, e);
              variantTimer.end('(data URL failed)');
              return { ok: false, byteLength: arrayBuffer.byteLength };
            }).then(function (result) {
              return finishCustomFontSource(result);
            });
          } catch (e) {
            debugLog(`[AFFO Content] Error decoding data: URL for ${fontName} variant ${index + 1}:`, e);
            variantTimer.end('(decode exception)');
            return Promise.resolve(finishCustomFontSource({ ok: false, byteLength: 0 }));
          }
        }

        // Handle HTTP/HTTPS URLs - download via background script
        var httpFontFormat = declaredFontFormat || AFFOFontFaceUtils.getFontFormat(fontUrl);
        httpFontFormat = httpFontFormat ? httpFontFormat.toUpperCase() : 'font';
        debugLog(`[AFFO Content] Found ${httpFontFormat} HTTP URL ${variantLabel}: ${fontUrl}`);

        return sendBackgroundMessage({
          type: 'affoFetch',
          url: fontUrl,
          binary: true
        }).then(function (response) {
          if (response && response.ok && response.binary && response.data) {
            var cacheStatus = response.cached ? 'cached' : 'downloaded';
            debugLog(`[AFFO Content] Custom font ${cacheStatus} ${index + 1} successful for ${fontName}`);

            var arrayBuffer = getArrayBufferFromBinaryResponseData(response.data);

            debugLog(`[AFFO Content] Created ArrayBuffer ${index + 1} for ${fontName} (${arrayBuffer.byteLength} bytes)`);
            variantTimer.mark('fetch', cacheStatus + ', ' + arrayBuffer.byteLength + ' bytes');

            // Create FontFace with ArrayBuffer and descriptors
            var fontFace = new FontFace(fontName, arrayBuffer, descriptors);
            return registerPageFace(fontName, fontFace, loadedCustomFontFaceKeys, loadKey).then(function () {
              debugLog(`[AFFO Content] Custom FontFace API successful for ${fontName} variant ${index + 1}`);
              variantTimer.end('(loaded)');
              return { ok: true, byteLength: arrayBuffer.byteLength };
            }).catch(function (e) {
              debugLog(`[AFFO Content] Custom FontFace API failed for ${fontName} variant ${index + 1}:`, e);
              variantTimer.end('(load failed)');
              return { ok: false, byteLength: arrayBuffer.byteLength };
            });

          } else {
            debugLog(`[AFFO Content] Custom font download ${index + 1} failed for ${fontUrl}`);
            variantTimer.end('(download failed)');
            return { ok: false, byteLength: 0 };
          }
        }).catch(function (e) {
          debugLog(`[AFFO Content] Custom font download ${index + 1} exception:`, e);
          variantTimer.end('(download exception)');
          return { ok: false, byteLength: 0 };
        }).then(function (result) {
          return finishCustomFontSource(result);
        });
      }

      function loadInitialCustomFontFaceJobs(jobs) {
        var results = [];
        var loadedBytes = 0;
        var deferredByBudget = [];
        var orderedJobs = jobs || [];

        function loadNext(index) {
          if (index >= orderedJobs.length) {
            return Promise.resolve();
          }
          if (index > 0 && FONTFACE_INITIAL_BYTE_BUDGET && loadedBytes >= FONTFACE_INITIAL_BYTE_BUDGET) {
            deferredByBudget = orderedJobs.slice(index);
            debugLog(`[AFFO Content] Initial custom font byte budget reached for ${fontName}: ${(loadedBytes / (1024 * 1024)).toFixed(2)}MB loaded, deferring ${deferredByBudget.length} variants`);
            return Promise.resolve();
          }

          return loadCustomFontFaceJob(orderedJobs[index]).then(function (result) {
            results.push(result);
            loadedBytes += getFontLoadByteLength(result);
            return loadNext(index + 1);
          });
        }

        return loadNext(0).then(function () {
          return {
            results: results,
            loadedBytes: loadedBytes,
            deferredByBudget: deferredByBudget
          };
        });
      }

      function scheduleDeferredCustomFontFaceLoads(deferredJobs) {
        var queuedDeferredJobs = (deferredJobs || []).filter(function (job) {
          if (!job || !job.loadKey) return false;
          if (loadedCustomFontFaceKeys[job.loadKey] || loadingCustomFontFaceKeys[job.loadKey] || queuedCustomFontFaceKeys[job.loadKey]) {
            return false;
          }
          queuedCustomFontFaceKeys[job.loadKey] = true;
          return true;
        });
        if (queuedDeferredJobs.length === 0) return;

        debugLog(`[AFFO Content] Deferring ${queuedDeferredJobs.length} custom font variants for ${fontName} (idle, serial)`);
        scheduleFontFaceDeferredWork(function () {
          runWithConcurrency(queuedDeferredJobs, 1, loadCustomFontFaceJob).then(function (results) {
            var successCount = countFontLoadSuccesses(results);
            if (successCount !== results.length) invalidateFontReuse(fontName);
            debugLog(`[AFFO Content] Deferred custom font load completed ${successCount}/${results.length} variants for ${fontName}`);
            notifyCustomFontLoaded(successCount);
          }).catch(function (e) {
            invalidateFontReuse(fontName);
            debugLog(`[AFFO Content] Deferred custom font load failed for ${fontName}:`, e);
          });
        });
      }

      return loadInitialCustomFontFaceJobs(customFontFaceJobs).then(function (initialResult) {
        var results = initialResult.results;
        var successCount = countFontLoadSuccesses(results);
        elementLog(`Loaded initial ${successCount}/${results.length} custom font variants for ${fontName} (${(initialResult.loadedBytes / (1024 * 1024)).toFixed(2)}MB)`);
        customTimer.end('(initial variants loaded)');
        notifyCustomFontLoaded(successCount);
        scheduleDeferredCustomFontFaceLoads(initialResult.deferredByBudget);
        return results;
      });

    } catch (e) {
      debugLog(`[AFFO Content] Custom FontFace API exception for ${fontName}:`, e);
      return Promise.resolve();
    }
  }

  // Parse @font-face blocks in a CSS sheet to map WOFF2 URLs to their unicode ranges
  function extractFontFaceEntries(cssText) {
    try {
      return AFFOFontFaceUtils.extractFontFaceEntries(cssText);
    } catch (e) {
      debugLog('[AFFO Content] Failed to parse font-face entries for unicode ranges:', e);
      return [];
    }
  }

  var FONTFACE_SUBSET_SAMPLE_LIMIT = 20000;
  var FONTFACE_MAX_UNIQUE_CODEPOINTS = 2000;
  var FONTFACE_VISIBLE_TEXT_NODE_LIMIT = 5000;
  var FONTFACE_MAX_SUBSET_DOWNLOADS = 16;
  var FONTFACE_INITIAL_BYTE_BUDGET = 1536 * 1024;
  var FONTFACE_DEFERRED_DOWNLOAD_DELAY_MS = 350;
  var FONTFACE_DEFERRED_IDLE_TIMEOUT_MS = 2500;
  var FONTFACE_PARSED_CSS_CACHE_LIMIT = 32;
  var FONTFACE_LAZY_SUBSET_OBSERVER_MS = 30000;
  var FONTFACE_LAZY_SUBSET_DEBOUNCE_MS = 600;
  var FONTFACE_CODEPOINT_SNAPSHOT_TTL_MS = 2000;
  var FONTFACE_FULL_SUBSET_FONTS = [
    'Charis SIL', 'Gentium Plus', 'Gentium Book Plus', 'Noto Sans Mono'
  ];
  var parsedFontFaceCssCache = {};
  var parsedFontFaceCssCacheOrder = [];
  var neededCodePointSnapshot = null;
  var neededCodePointSnapshotAt = 0;

  function getParsedFontFaceCssCacheKey(cssText, cacheKey) {
    if (cacheKey) return String(cacheKey);
    var css = String(cssText || '');
    return 'inline:' + css.length + ':' + css.slice(0, 80) + ':' + css.slice(-80);
  }

  function rememberParsedFontFaceCssCacheKey(key) {
    parsedFontFaceCssCacheOrder = parsedFontFaceCssCacheOrder.filter(function (existingKey) {
      return existingKey !== key;
    });
    parsedFontFaceCssCacheOrder.push(key);
    while (parsedFontFaceCssCacheOrder.length > FONTFACE_PARSED_CSS_CACHE_LIMIT) {
      var oldestKey = parsedFontFaceCssCacheOrder.shift();
      delete parsedFontFaceCssCache[oldestKey];
    }
  }

  function getParsedFontFaceEntriesForCss(cssText, cacheKey) {
    var key = getParsedFontFaceCssCacheKey(cssText, cacheKey);
    if (parsedFontFaceCssCache[key]) {
      rememberParsedFontFaceCssCacheKey(key);
      debugLog('[AFFO Content] Parsed Google Fonts CSS cache hit: ' + key);
      return parsedFontFaceCssCache[key].entries;
    }

    var parseTimer = createAffoTimer('Parse Google Fonts CSS');
    var entries = extractFontFaceEntries(cssText);
    parsedFontFaceCssCache[key] = {
      entries: entries,
      timestamp: Date.now()
    };
    rememberParsedFontFaceCssCacheKey(key);
    parseTimer.end('(' + entries.length + ' @font-face entries)');
    return entries;
  }

  function dedupeUrls(urls) {
    if (!urls || urls.length === 0) return [];
    var seen = new Set();
    var unique = [];
    urls.forEach(function (url) {
      if (!seen.has(url)) {
        seen.add(url);
        unique.push(url);
      }
    });
    return unique;
  }

  function getArrayBufferFromBinaryResponseData(data) {
    return AFFOMessaging.decodeBinaryResponseData(data);
  }

  function hasHiddenAncestorForFontSubsetScan(element, visibilityCache) {
    if (visibilityCache && visibilityCache.has(element)) {
      return visibilityCache.get(element);
    }
    var el = element;
    var visited = [];
    var depth = 0;
    var hidden = false;
    while (el && el.nodeType === 1 && depth < 12) {
      if (visibilityCache && visibilityCache.has(el)) {
        hidden = visibilityCache.get(el);
        break;
      }
      visited.push(el);
      var tagName = el.tagName;
      if (INLINE_MEANINGFUL_IGNORE_TAGS[tagName] || tagName === 'SVG' || tagName === 'CANVAS') {
        hidden = true;
        break;
      }
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
        hidden = true;
        break;
      }

      try {
        var style = window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (style && (style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse' ||
          style.contentVisibility === 'hidden')) {
          hidden = true;
          break;
        }
      } catch (_) { }

      if (el === document.body) break;
      el = el.parentElement;
      depth++;
    }
    if (visibilityCache) {
      visited.forEach(function (visitedElement) {
        visibilityCache.set(visitedElement, hidden);
      });
    }
    return hidden;
  }

  function addTextCodePoints(text, needed, stats) {
    if (!text) return false;
    var added = false;
    var limit = Math.min(text.length, Math.max(0, FONTFACE_SUBSET_SAMPLE_LIMIT - stats.sampledCodeUnits));
    var consumedCodeUnits = 0;
    for (var i = 0; i < limit; i++) {
      var codePoint = text.codePointAt(i);
      if (!Number.isFinite(codePoint)) continue;
      needed.add(codePoint);
      added = true;
      consumedCodeUnits++;
      if (codePoint > 0xFFFF) {
        i++;
        consumedCodeUnits++;
      }
      if (FONTFACE_MAX_UNIQUE_CODEPOINTS && needed.size >= FONTFACE_MAX_UNIQUE_CODEPOINTS) {
        break;
      }
    }
    stats.sampledCodeUnits += consumedCodeUnits;
    return added;
  }

  // Collect a snapshot of code points in the current document to choose subsets
  function scanNeededCodePoints(roots) {
    var needed = new Set();
    var stats = {
      sampledCodeUnits: 0,
      scannedTextNodes: 0
    };
    try {
      if (document.body && document.createTreeWalker) {
        var filterAccept = window.NodeFilter ? window.NodeFilter.FILTER_ACCEPT : 1;
        var filterReject = window.NodeFilter ? window.NodeFilter.FILTER_REJECT : 2;
        var showText = window.NodeFilter ? window.NodeFilter.SHOW_TEXT : 4;
        var visibilityCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
        function acceptTextNode(node) {
          var text = node && node.nodeValue ? node.nodeValue : '';
          if (!text || !text.trim()) return filterReject;
          if (!node.parentElement || hasHiddenAncestorForFontSubsetScan(node.parentElement, visibilityCache)) return filterReject;
          return filterAccept;
        }
        function hasBudget() {
          return stats.sampledCodeUnits < FONTFACE_SUBSET_SAMPLE_LIMIT &&
            stats.scannedTextNodes < FONTFACE_VISIBLE_TEXT_NODE_LIMIT &&
            (!FONTFACE_MAX_UNIQUE_CODEPOINTS || needed.size < FONTFACE_MAX_UNIQUE_CODEPOINTS);
        }
        (roots || [document.body]).some(function (root) {
          if (!hasBudget()) return true;
          if (root.nodeType === 3) {
            if (acceptTextNode(root) === filterAccept) {
              stats.scannedTextNodes++;
              addTextCodePoints(root.nodeValue || '', needed, stats);
            }
          } else {
            var walker = document.createTreeWalker(root, showText, { acceptNode: acceptTextNode });
            var node;
            while (hasBudget() && (node = walker.nextNode())) {
              stats.scannedTextNodes++;
              addTextCodePoints(node.nodeValue || '', needed, stats);
            }
          }
          return false;
        });
      }

      if (!roots && needed.size === 0 && document.body && typeof document.body.textContent === 'string') {
        addTextCodePoints(document.body.textContent.slice(0, FONTFACE_SUBSET_SAMPLE_LIMIT), needed, stats);
      }

      // If nothing was captured (empty pages), bias toward basic Latin so pages still render
      if (!roots && needed.size === 0) {
        addTextCodePoints('Hello', needed, stats);
      }
      debugLog(`[AFFO Content] Collected ${needed.size} visible code points from ${stats.sampledCodeUnits} sampled code units across ${stats.scannedTextNodes} text nodes`);
    } catch (e) {
      debugLog('[AFFO Content] Failed to collect needed code points:', e);
    }
    return needed;
  }

  function collectNeededCodePoints(options) {
    var forceFresh = !!(options && options.fresh);
    var now = Date.now();
    if (!forceFresh && neededCodePointSnapshot && now - neededCodePointSnapshotAt < FONTFACE_CODEPOINT_SNAPSHOT_TTL_MS) {
      debugLog('[AFFO Content] Reusing recent visible code-point snapshot');
      return neededCodePointSnapshot;
    }
    neededCodePointSnapshot = scanNeededCodePoints();
    neededCodePointSnapshotAt = now;
    return neededCodePointSnapshot;
  }

  function isFontLoadSuccess(result) {
    return result === true || !!(result && result.ok === true);
  }

  function getFontLoadByteLength(result) {
    return result && Number.isFinite(result.byteLength) ? result.byteLength : 0;
  }

  function countFontLoadSuccesses(results) {
    return (results || []).filter(isFontLoadSuccess).length;
  }

  function scheduleFontFaceDeferredWork(callback) {
    setTimeout(function () {
      if (window.requestIdleCallback) {
        window.requestIdleCallback(callback, { timeout: FONTFACE_DEFERRED_IDLE_TIMEOUT_MS });
      } else {
        callback();
      }
    }, FONTFACE_DEFERRED_DOWNLOAD_DELAY_MS);
  }

  function runWithConcurrency(items, limit, handler) {
    if (!Array.isArray(items) || items.length === 0) return Promise.resolve([]);
    var results = new Array(items.length);
    var nextIndex = 0;
    var inFlight = 0;
    var maxParallel = Math.max(1, limit || 1);

    return new Promise(function (resolve) {
      function launchNext() {
        if (nextIndex >= items.length && inFlight === 0) {
          resolve(results);
          return;
        }
        while (inFlight < maxParallel && nextIndex < items.length) {
          (function (index) {
            inFlight++;
            Promise.resolve(handler(items[index], index))
              .then(function (result) { results[index] = result; })
              .catch(function () { results[index] = false; })
              .then(function () {
                inFlight--;
                launchNext();
              });
          })(nextIndex++);
        }
      }
      launchNext();
    });
  }

  function tryFontFaceAPI(fontConfig) {
    var fontName = fontConfig.fontName;
    if (!window.FontFace || !document.fonts) {
      debugLog(`[AFFO Content] FontFace API not supported for ${fontName}`);
      return Promise.resolve();
    }

    try {
      var googleTimer = createAffoTimer('Google FontFace ' + fontName);
      var resolvedCssUrl = '';
      debugLog(`[AFFO Content] Downloading WOFF2 font data for ${fontName} via background script`);

      return resolveCss2Url(fontName, { fallbackWhenMissing: true }).then(function (cssUrl) {
        if (!cssUrl) {
          debugLog(`[AFFO Content] No css2Url for ${fontName} — skipping FontFace download`);
          googleTimer.end('(no css2Url)');
          return null;
        }
        resolvedCssUrl = cssUrl;
        googleTimer.mark('css2-url');
        debugLog(`[AFFO Content] Using runtime css2Url for ${fontName}`);
        return sendBackgroundMessage({
          type: 'affoFetch',
          url: cssUrl,
          binary: false
        });
      }).then(function (response) {
        if (!response) return;
        if (response && response.ok && !response.binary && response.data) {
          debugLog(`[AFFO Content] Got Google Fonts CSS for ${fontName}`);
          googleTimer.mark('css-fetch', response.cached ? '(cache hit)' : '(fetched)');

          // Parse CSS to extract WOFF2 URLs
          var css = response.data;
          var woff2Matches = css.match(/url\(([^)]+\.woff2[^)]*)\)/g);

          if (woff2Matches && woff2Matches.length > 0) {
            debugLog(`[AFFO Content] Found ${woff2Matches.length} WOFF2 URLs in CSS (different subsets/styles)`);

            // Extract all WOFF2 URLs first, then narrow to the configured style
            // and weight plus 700 for bold descendants.
            var fontFaceEntries = getParsedFontFaceEntriesForCss(css, resolvedCssUrl || fontName);
            var candidateEntries = filterGoogleFontFaceEntriesForConfig(fontFaceEntries, fontConfig);
            var woff2Urls = (candidateEntries.length > 0 ? candidateEntries.map(function (entry) {
              return entry.url;
            }) : woff2Matches.map(function (match) {
              return match.replace(/url\((['"]?)([^'"]+)\1\)/, '$2');
            }));
            var uniqueWoff2Urls = dedupeUrls(woff2Urls);
            var totalCssWoff2UrlCount = dedupeUrls(fontFaceEntries.map(function (entry) { return entry.url; })).length || uniqueWoff2Urls.length;
            var descriptorMap = buildDescriptorMapByUrl(candidateEntries.length > 0 ? candidateEntries : fontFaceEntries);
            debugLog(`[AFFO Content] Eligible WOFF2 URLs after style/weight filtering: ${uniqueWoff2Urls.length}/${totalCssWoff2UrlCount} for ${fontName}`);
            googleTimer.mark('css-parse', fontFaceEntries.length + ' entries, ' + uniqueWoff2Urls.length + ' eligible URLs');

            // Skip subset filtering for fonts with comprehensive IPA/Unicode coverage
            var skipSubsetFiltering = FONTFACE_FULL_SUBSET_FONTS.indexOf(fontName) !== -1;
            var fontFaceEntriesForSelection = candidateEntries.length > 0 ? candidateEntries : fontFaceEntries;
            var filteredUrls;
            var lazyUrls = [];
            if (skipSubsetFiltering) {
              filteredUrls = uniqueWoff2Urls;
              debugLog('[AFFO Content] Skipping subset filtering for IPA-complete font: ' + fontName);
            } else {
              // Build unicode-range map per URL so we can mimic browser subset selection
              var neededCodePoints = collectNeededCodePoints();
              filteredUrls = AFFOFontFaceUtils.selectUrlsByUnicodeRange(uniqueWoff2Urls, fontFaceEntriesForSelection, neededCodePoints, {
                fontConfig: fontConfig,
                maxUrls: FONTFACE_MAX_SUBSET_DOWNLOADS
              });
              var filteredUrlSet = new Set(filteredUrls);
              lazyUrls = uniqueWoff2Urls.filter(function (url) {
                return !filteredUrlSet.has(url);
              });

              if (FONTFACE_MAX_SUBSET_DOWNLOADS && uniqueWoff2Urls.length > filteredUrls.length &&
                filteredUrls.length === FONTFACE_MAX_SUBSET_DOWNLOADS) {
                debugWarn(`[AFFO Content] Using ${filteredUrls.length}/${uniqueWoff2Urls.length} subsets for ${fontName} (cap ${FONTFACE_MAX_SUBSET_DOWNLOADS})`);
              }
            }
            googleTimer.mark('subset-select', filteredUrls.length + ' selected, ' + lazyUrls.length + ' lazy');

            // Prioritize Latin subsets for faster initial render. Google Fonts
            // WOFF2 URLs are opaque, so classify by parsed unicode-range.
            var urlGroups = AFFOFontFaceUtils.classifyFontFaceUrlsByUnicodeRange(filteredUrls, fontFaceEntriesForSelection);
            var latinUrls = AFFOFontFaceUtils.sortFontFaceUrlsForConfig(
              urlGroups.latinUrls,
              fontFaceEntriesForSelection,
              fontConfig
            );
            var latinExtUrls = AFFOFontFaceUtils.sortFontFaceUrlsForConfig(
              urlGroups.latinExtUrls,
              fontFaceEntriesForSelection,
              fontConfig
            );
            var otherUrls = AFFOFontFaceUtils.sortFontFaceUrlsForConfig(
              urlGroups.otherUrls,
              fontFaceEntriesForSelection,
              fontConfig
            );

            debugLog(`[AFFO Content] Prioritizing font loading after unicode filtering: ${latinUrls.length} Latin, ${latinExtUrls.length} Latin-ext, ${otherUrls.length} other subsets for ${fontName}`);

            // Load core Latin first, then defer broader coverage serially to
            // reduce first-apply memory spikes on FontFace-only domains.
            var prioritizedUrls = latinUrls.concat(latinExtUrls).concat(otherUrls);

            if (prioritizedUrls.length === 0) {
              debugLog(`[AFFO Content] No WOFF2 URLs selected after unicode filtering for ${fontName}`);
              googleTimer.end('(no selected WOFF2 URLs)');
              return Promise.resolve();
            }

            debugLog(`[AFFO Content] Selected ${prioritizedUrls.length}/${uniqueWoff2Urls.length} eligible WOFF2 URLs for ${fontName} after unicode filtering (${totalCssWoff2UrlCount} total CSS URLs; ${getWantedGoogleFontStyle(fontConfig)}, configured/bold weights)`);

            var urlOrder = {};
            prioritizedUrls.forEach(function (url, index) {
              urlOrder[url] = index;
            });
            var lazyUrlOrder = {};
            lazyUrls.forEach(function (url, index) {
              lazyUrlOrder[url] = index;
            });

            var initialUrls = latinUrls.slice();
            var deferredUrls = latinExtUrls.concat(otherUrls);
            if (initialUrls.length === 0) {
              initialUrls = prioritizedUrls.slice(0, 1);
              deferredUrls = prioritizedUrls.slice(1);
            }
            stopLazyGoogleSubsetObserver(fontName, 'new apply');

            function loadGoogleWoff2Url(woff2Url) {
              var displayLabel = Object.prototype.hasOwnProperty.call(urlOrder, woff2Url) ?
                ((urlOrder[woff2Url] + 1) + '/' + prioritizedUrls.length) :
                (Object.prototype.hasOwnProperty.call(lazyUrlOrder, woff2Url) ?
                  ('lazy ' + (lazyUrlOrder[woff2Url] + 1) + '/' + lazyUrls.length) :
                  ('?/' + prioritizedUrls.length));
              var subsetTimer = createAffoTimer('Google WOFF2 ' + fontName + ' ' + displayLabel);
              debugLog(`[AFFO Content] Requesting WOFF2 ${displayLabel}: ${woff2Url}`);

              var descriptors = descriptorMap[woff2Url] || { display: 'swap' };
              var loadKey = getGoogleFontFaceLoadKey(fontName, descriptors);
              delete queuedGoogleFontFaceKeys[loadKey];
              if (!pageFonts.has(fontName)) return Promise.resolve({ ok: false, byteLength: 0 });
              if (loadedGoogleFontFaceKeys[loadKey]) {
                debugLog(`[AFFO Content] FontFace already loaded for ${fontName} subset ${displayLabel}, skipping`);
                subsetTimer.end('(already loaded)');
                return Promise.resolve({ ok: true, byteLength: 0, skipped: true });
              }
              if (loadingGoogleFontFaceKeys[loadKey]) {
                debugLog(`[AFFO Content] FontFace already queued for ${fontName} subset ${displayLabel}, skipping duplicate request`);
                subsetTimer.end('(already loading)');
                return Promise.resolve({ ok: true, byteLength: 0, skipped: true });
              }
              loadingGoogleFontFaceKeys[loadKey] = true;

              return sendBackgroundMessage({
                type: 'affoFetch',
                url: woff2Url,
                binary: true
              }).then(function (woff2Response) {
                if (woff2Response && woff2Response.ok && woff2Response.binary && woff2Response.data) {
                  var cacheStatus = woff2Response.cached ? 'cache hit' : 'downloaded';
                  debugLog(`[AFFO Content] WOFF2 ${cacheStatus} ${displayLabel} successful for ${fontName}`);

                  var arrayBuffer = getArrayBufferFromBinaryResponseData(woff2Response.data);

                  debugLog(`[AFFO Content] Created ArrayBuffer ${displayLabel} for ${fontName} (${arrayBuffer.byteLength} bytes)`);
                  subsetTimer.mark('fetch', cacheStatus + ', ' + arrayBuffer.byteLength + ' bytes');

                  // Create FontFace with ArrayBuffer - load each subset
                  var fontFace = new FontFace(fontName, arrayBuffer, descriptors);
                  return registerPageFace(fontName, fontFace, loadedGoogleFontFaceKeys, loadKey).then(function () {
                    debugLog(`[AFFO Content] FontFace API successful for ${fontName} subset ${displayLabel}`);
                    subsetTimer.end('(loaded)');
                    return { ok: true, byteLength: arrayBuffer.byteLength };
                  }).catch(function (e) {
                    debugLog(`[AFFO Content] FontFace API failed for ${fontName} subset ${displayLabel}:`, e);
                    subsetTimer.end('(load failed)');
                    return { ok: false, byteLength: arrayBuffer.byteLength };
                  });

                } else {
                  debugLog(`[AFFO Content] WOFF2 request ${displayLabel} failed for ${woff2Url}`);
                  subsetTimer.end('(request failed)');
                  return { ok: false, byteLength: 0 };
                }
              }).catch(function (e) {
                debugLog(`[AFFO Content] WOFF2 request ${displayLabel} exception:`, e);
                subsetTimer.end('(request exception)');
                return { ok: false, byteLength: 0 };
              }).then(function (result) {
                delete loadingGoogleFontFaceKeys[loadKey];
                return result;
              });
            }

            function reserveGoogleWoff2Urls(urls) {
              return (urls || []).filter(function (woff2Url) {
                var descriptors = descriptorMap[woff2Url] || { display: 'swap' };
                var loadKey = getGoogleFontFaceLoadKey(fontName, descriptors);
                if (loadedGoogleFontFaceKeys[loadKey] || loadingGoogleFontFaceKeys[loadKey] || queuedGoogleFontFaceKeys[loadKey]) {
                  return false;
                }
                queuedGoogleFontFaceKeys[loadKey] = true;
                return true;
              });
            }

            function loadInitialGoogleWoff2Urls(urls) {
              var results = [];
              var loadedBytes = 0;
              var deferredByBudget = [];
              var orderedUrls = urls || [];

              function loadNext(index) {
                if (index >= orderedUrls.length) {
                  return Promise.resolve();
                }
                if (index > 0 && FONTFACE_INITIAL_BYTE_BUDGET && loadedBytes >= FONTFACE_INITIAL_BYTE_BUDGET) {
                  deferredByBudget = orderedUrls.slice(index);
                  debugLog(`[AFFO Content] Initial WOFF2 byte budget reached for ${fontName}: ${(loadedBytes / (1024 * 1024)).toFixed(2)}MB loaded, deferring ${deferredByBudget.length} subsets`);
                  return Promise.resolve();
                }

                return loadGoogleWoff2Url(orderedUrls[index]).then(function (result) {
                  results.push(result);
                  loadedBytes += getFontLoadByteLength(result);
                  return loadNext(index + 1);
                });
              }

              return loadNext(0).then(function () {
                return {
                  results: results,
                  loadedBytes: loadedBytes,
                  deferredByBudget: deferredByBudget
                };
              });
            }

            function scheduleDeferredGoogleWoff2Loads() {
              var queuedDeferredUrls = reserveGoogleWoff2Urls(deferredUrls);
              if (queuedDeferredUrls.length === 0) return;
              debugLog(`[AFFO Content] Deferring ${queuedDeferredUrls.length} secondary WOFF2 subsets for ${fontName} (idle, serial)`);
              scheduleFontFaceDeferredWork(function () {
                runWithConcurrency(queuedDeferredUrls, 1, loadGoogleWoff2Url).then(function (results) {
                  var successCount = countFontLoadSuccesses(results);
                  if (successCount !== results.length) invalidateFontReuse(fontName);
                  debugLog(`[AFFO Content] Deferred WOFF2 load completed ${successCount}/${results.length} subsets for ${fontName}`);
                }).catch(function (e) {
                  invalidateFontReuse(fontName);
                  debugLog(`[AFFO Content] Deferred WOFF2 load failed for ${fontName}:`, e);
                });
              });
            }

            function scheduleLazyGoogleWoff2Loads() {
              if (lazyUrls.length === 0) return;
              if (!window.MutationObserver || !document.body) {
                debugLog(`[AFFO Content] Lazy Google subset observer unavailable for ${fontName}; ${lazyUrls.length} subsets will stay unloaded until reapply`);
                return;
              }

              var remainingLazyUrls = lazyUrls.slice();
              var record = { check: runLazySubsetCheck, timeoutId: null };
              lazyGoogleSubsetObservers[fontName] = record;

              function disconnect(reason) {
                stopLazyGoogleSubsetObserver(fontName, reason);
              }

              function removeQueuedFromRemaining(queuedUrls) {
                var queuedSet = new Set(queuedUrls);
                remainingLazyUrls = remainingLazyUrls.filter(function (url) {
                  return !queuedSet.has(url);
                });
              }

              function runLazySubsetCheck(neededCodePoints) {
                if (remainingLazyUrls.length === 0) {
                  disconnect('all lazy subsets considered');
                  return;
                }

                var matchedUrls = AFFOFontFaceUtils.selectUrlsByUnicodeRange(remainingLazyUrls, fontFaceEntriesForSelection, neededCodePoints, {
                  maxUrls: FONTFACE_MAX_SUBSET_DOWNLOADS,
                  fallbackWhenNoMatch: false
                });
                var queuedLazyUrls = reserveGoogleWoff2Urls(matchedUrls);
                if (queuedLazyUrls.length === 0) return;

                removeQueuedFromRemaining(queuedLazyUrls);
                debugLog(`[AFFO Content] Lazy-loading ${queuedLazyUrls.length} newly needed WOFF2 subsets for ${fontName} (new matching text); ${remainingLazyUrls.length} still lazy`);
                scheduleFontFaceDeferredWork(function () {
                  var lazyTimer = createAffoTimer('Lazy Google WOFF2 ' + fontName);
                  runWithConcurrency(queuedLazyUrls, 1, loadGoogleWoff2Url).then(function (results) {
                    var successCount = countFontLoadSuccesses(results);
                    if (successCount !== results.length) invalidateFontReuse(fontName);
                    lazyTimer.end('(' + successCount + '/' + results.length + ' subsets loaded)');
                  }).catch(function (e) {
                    lazyTimer.end('(failed)');
                    invalidateFontReuse(fontName);
                    debugLog(`[AFFO Content] Lazy WOFF2 load failed for ${fontName}:`, e);
                  });
                });

                if (remainingLazyUrls.length === 0) {
                  disconnect('all lazy subsets queued');
                }
              }

              ensureLazyGoogleSubsetObserver();
              record.timeoutId = setTimeout(function () {
                // Recheck coverage on a new weight or LC edit after observation ends.
                invalidateFontReuse(fontName);
                disconnect('timeout');
              }, FONTFACE_LAZY_SUBSET_OBSERVER_MS);
              debugLog(`[AFFO Content] Watching for newly needed Google font subsets for ${fontName}: ${lazyUrls.length} lazy subsets for ${FONTFACE_LAZY_SUBSET_OBSERVER_MS}ms`);
            }

            return loadInitialGoogleWoff2Urls(initialUrls).then(function (initialResult) {
              var results = initialResult.results;
              if (initialResult.deferredByBudget.length) {
                deferredUrls = dedupeUrls(initialResult.deferredByBudget.concat(deferredUrls));
              }
              var successCount = countFontLoadSuccesses(results);
              debugLog(`[AFFO Content] Loaded initial WOFF2 subsets ${successCount}/${results.length} for ${fontName} (${(initialResult.loadedBytes / (1024 * 1024)).toFixed(2)}MB)`);
              googleTimer.mark('initial-load', successCount + '/' + results.length + ' subsets');
              if (results.length && successCount === results.length &&
                  initialUrls.every(url => loadedGoogleFontFaceKeys[getGoogleFontFaceLoadKey(fontName, descriptorMap[url])])) {
                pageFonts.get(fontName).variableFace = sharedGoogleWeightRange(fontFaceEntries, fontConfig);
              }
              scheduleDeferredGoogleWoff2Loads();
              scheduleLazyGoogleWoff2Loads();
              googleTimer.end('(initial pipeline complete)');
              return results;
            });

          } else {
            debugLog(`[AFFO Content] No WOFF2 URLs found in Google Fonts CSS for ${fontName}`);
            googleTimer.end('(no WOFF2 URLs)');
            return Promise.resolve();
          }
        } else {
          debugLog(`[AFFO Content] Failed to get Google Fonts CSS for ${fontName}:`, response ? response.error : 'No response');
          googleTimer.end('(CSS fetch failed)');
          return Promise.resolve();
        }
      }).catch(function (e) {
        debugLog(`[AFFO Content] Google Fonts CSS fetch exception for ${fontName}:`, e);
        googleTimer.end('(exception)');
        return Promise.resolve();
      });

    } catch (e) {
      debugLog(`[AFFO Content] FontFace API data URL exception for ${fontName}:`, e);
      return Promise.resolve();
    }
  }

  // Track which font types have been walked on this page to avoid redundant scans
  var elementWalkerCompleted = {};
  var elementWalkerRechecksScheduled = {};
  // In-flight promise cache — prevents concurrent walkers for the same types
  var elementWalkerInFlight = {}; // fontType → Promise

  // Snapshot live computed styles before any marker in this chunk can
  // activate replacement CSS or change the inherited font of a descendant.
  function markElementForTypes(element, cs, typeSet, markedCounts, writes, scoped) {
    var detectedType = getElementFontType(element, cs, scoped);
    var currentMarker = element.getAttribute('data-affo-font-type');
    if (detectedType && typeSet[detectedType]) {
      var bold = isBoldFontWeightValue(cs.fontWeight);
      var needsOriginal = !element.getAttribute('data-affo-original-font-type');
      var oldBold = element.getAttribute('data-affo-was-bold');
      if (currentMarker !== detectedType || needsOriginal || oldBold !== (bold ? 'true' : null)) {
        writes.push(function () {
          if (currentMarker !== detectedType) element.setAttribute('data-affo-font-type', detectedType);
          if (needsOriginal) element.setAttribute('data-affo-original-font-type', detectedType);
          if (bold) element.setAttribute('data-affo-was-bold', 'true');
          else if (oldBold !== null) element.removeAttribute('data-affo-was-bold');
        });
      }
      if (markedCounts) markedCounts[detectedType]++;
    } else if (currentMarker && typeSet[currentMarker]) {
      writes.push(function () {
        element.removeAttribute('data-affo-font-type');
        element.removeAttribute('data-affo-original-font-type');
        element.removeAttribute('data-affo-was-bold');
      });
    }
  }

  // Scoped marker for mutation-driven updates: walks only the given added-node
  // subtree roots (not the whole document) and marks text-owning elements.
  // For non-inline TMI this is sufficient on its own — the injected attribute-
  // selector CSS styles the freshly marked nodes automatically. Mirrors the
  // full walker's acceptNode/visibility/interactive-subtree pruning so results
  // are identical to a full re-walk over just that subtree.
  function markTypesInRoots(roots, types, job) {
    if (!roots.length || !types.length) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var rootIndex = 0;
      var root = null;
      var walker = null;
      var element = null;
      var timer = null;
      function finish(error) {
        clearTimeout(timer);
        job.cancel = null;
        if (error) reject(error);
        else resolve();
      }
      job.cancel = function () { finish(); };

      function processScopedChunk() {
        try {
          if (dynamicMutationJob !== job) { finish(); return; }
          var activeTypes = getMutationTmiTypes();
          var typeSet = {};
          types.forEach(function (ft) { if (activeTypes.indexOf(ft) !== -1) typeSet[ft] = true; });
          if (Object.keys(typeSet).length === 0) { finish(); return; }
          resetFixedPositionUiCache();
          var startedAt = getAffoNow();
          var checkedRoot = null;
          var writes = [];
          // A page can move the saved cursor into a dialog or remove it while
          // we yield. Restart at the live root so traversal rechecks pruning
          // and still reaches the remaining siblings.
          if (root && walker && (!root.contains(walker.currentNode) || isInsideTmiPrunedSubtree(walker.currentNode))) {
            walker.currentNode = root;
            element = root;
          }
          while (root || rootIndex < roots.length) {
            if (!root) {
              root = roots[rootIndex++];
              walker = null;
              element = root;
            }
            if (!root || (root !== checkedRoot && (root.nodeType !== 1 || !document.contains(root) ||
                isTmiPrunedSubtreeRoot(root) || isInsideTmiPrunedSubtree(root) || insideCollapsedTmiRoot(root) ||
                !isInOrContainsChatGptContent(root)))) {
              root = null;
            } else {
              checkedRoot = root;
              if (!walker) {
                walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
                  acceptNode: function (node) {
                    // Visit even non-text owners so traversal itself shares the
                    // budget, rather than skipping a large subtree in nextNode.
                    return isTmiPrunedSubtreeRoot(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
                  }
                });
              }
              if (element && root.contains(element) && elementMayOwnTmiText(element) && isInsideChatGptContent(element)) {
                var cs = window.getComputedStyle(element);
                if (cs.display !== 'none' && cs.visibility !== 'hidden') {
                  markElementForTypes(element, cs, typeSet, null, writes, true);
                }
              }
              element = walker.nextNode();
              if (!element) root = null;
            }
            if (getAffoNow() - startedAt >= WALKER_YIELD_BUDGET_MS) {
              writes.forEach(function (write) { write(); });
              timer = setTimeout(processScopedChunk, 0);
              return;
            }
          }
          writes.forEach(function (write) { write(); });
          finish();
        } catch (error) {
          finish(error);
        }
      }
      processScopedChunk();
    });
  }

  // Element type detection logic (module-scope so both single and unified walker can use it)
  // computedStyle is passed from the walker to avoid a second getComputedStyle call
  function getElementFontType(element, computedStyle, scoped) {
    var tagName = element.tagName.toLowerCase();
    var className = element.className || '';
    var style = element.style.fontFamily || '';

    if (!isInsideChatGptContent(element)) return null;

    // Fixed-position subtrees are page UI rather than reading content. This
    // catches overlays whose markup lacks role="dialog" / aria-modal, including
    // fixed ancestors with several static-position descendants.
    if (isInsideFixedPositionUi(element, computedStyle)) return null;

    // Exclude headings, UI elements, and form controls
    if (['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'nav', 'header', 'footer', 'aside', 'form', 'figcaption', 'button', 'input', 'select', 'textarea', 'label'].indexOf(tagName) !== -1) return null;

    // Scoped walks validate the root and cursor on every resume and prune
    // excluded subtrees as they descend. Full walks can start inside one.
    if (element.closest) {
      var closestSelector = 'h1, h2, h3, h4, h5, h6, figcaption';
      if (!scoped) closestSelector += ', ' + getTmiPrunedSubtreeSelector();
      if (shouldIgnoreComments()) closestSelector += ', .comments-page';
      if (element.closest(closestSelector)) return null;
    }

    if (!scoped && isInsideDropCap(element)) return null;

    if (isSubstackShareOrGiftButton(element) || isSubstackPrimaryButtonWrapperText(element)) return null;

    if (isInsideArticleDeck(element)) {
      clearAffoProtection(element);
      return null;
    }

    // Exclude ARIA landmark roles
    var role = element.getAttribute && element.getAttribute('role');
    if (role && ['navigation', 'banner', 'contentinfo', 'complementary'].indexOf(role) !== -1) return null;

    // Convert className safely for pattern matching
    var classText = (typeof className === 'string' ? className : className.toString()).toLowerCase();

    // Exclude navigation and UI class names
    if (classText && /\b(nav|menu|header|footer|sidebar|toolbar|breadcrumb|caption)\b/i.test(classText)) return null;

    // Semantic code containers should stay eligible even when syntax highlighters
    // move all visible text into nested token spans, leaving the wrapper with no
    // direct text nodes of its own.
    if (['code', 'pre', 'kbd', 'samp', 'tt'].indexOf(tagName) !== -1) return 'mono';

    // Exclude syntax highlighting and code blocks
    if (classText && /\b(hljs|token|prettyprint|prettyprinted|sourceCode|wp-block-code|wp-block-preformatted|terminal)\b/.test(classText)) return null;
    if (classText && /\blanguage-/.test(classText)) return null;

    // Exclude small-caps classes
    if (classText && /\b(small-caps|smallcaps|smcp)\b/.test(classText)) return null;
    if (classText && /(?:^|\s)sc(?:\s|$)/.test(classText)) return null;

    // Exclude metadata and byline patterns, but do not mistake font family
    // utility classes such as "font-meta-serif-pro" for page metadata.
    if (hasNonFontClassTokenMatch(className, /(?:^|[-_])(byline|author|date|meta)(?:[-_]|$)/)) return null;

    // Exclude widget, ad, and UI chrome patterns
    if (classText && /\b(widget|dropdown|modal|tooltip|advertisement)\b/.test(classText)) return null;

    // Exclude WhatFont overlay elements
    if (classText && /whatfont/.test(classText)) return null;
    var elId = element.id || '';
    if (elId && /whatfont/.test(elId)) return null;

    // Mark direct-text nodes, plus semantic text containers whose content is
    // split across simple inline wrappers (e.g. Substack paragraphs made of
    // span/br/span). Larger structural wrappers still stay unmarked.
    if (!elementOwnsTmiText(element)) return null;

    // Once AFFO has marked an element, its computed font-family may reflect the
    // replacement font rather than the page's original serif/sans/mono role.
    // Preserve the original role so font-load rechecks do not remove markers
    // when applying a serif font to sans content or vice versa.
    var currentAffoType = element.getAttribute && element.getAttribute('data-affo-font-type');
    var originalAffoType = element.getAttribute && element.getAttribute('data-affo-original-font-type');
    if (currentAffoType && (originalAffoType === 'serif' || originalAffoType === 'sans' || originalAffoType === 'mono')) {
      return originalAffoType;
    }

    // Use computed font-family from the style already obtained by the walker
    var computedFontFamily = computedStyle.fontFamily || '';

    // Skip elements using preserved fonts (icon fonts, etc.)
    var computedParts = null;
    if (preservedFonts.size > 0 && computedFontFamily) {
      computedParts = computedFontFamily.split(',').map(function (s) { return s.trim().toLowerCase().replace(/['"]/g, ''); });
      for (var pi = 0; pi < computedParts.length; pi++) {
        if (preservedFonts.has(computedParts[pi])) return null;
      }
    }

    var styleText = style.toLowerCase();
    var computedText = computedFontFamily.toLowerCase();
    var fontHintClassText = getTmiFontHintClassText(className);

    // Check for monospace keywords
    if (/\b(monospace|mono|code)\b/.test(fontHintClassText) ||
      /\b(monospace|mono)\b/.test(styleText)) return 'mono';

    // Check computed font names before class/inline serif/sans hints so
    // inactive utility tokens cannot override the font actually being rendered.
    // e.g. "Spectral", serif, ..., sans-serif → Spectral is known serif, don't misclassify as sans
    // Reuse computedParts if already parsed for preserved fonts check, otherwise parse now
    if (!computedParts) computedParts = computedFontFamily.split(',').map(function (s) { return s.trim().toLowerCase().replace(/['"]/g, ''); });
    for (var i = 0; i < computedParts.length; i++) {
      if (knownSerifFonts.has(computedParts[i])) {
        return 'serif';
      }
      if (knownSansFonts.has(computedParts[i])) {
        return 'sans';
      }
    }

    // Family-suffix fallback for names like "Stack Sans" / "Stack Serif".
    // Treat "... Sans Serif" as sans (same intent as generic sans-serif).
    for (var si = 0; si < computedParts.length; si++) {
      var family = computedParts[si];
      if (!family) continue;
      if (/\bsans(?:-|\s)+serif$/.test(family)) return 'sans';
      if (/\bsans$/.test(family)) return 'sans';
      if (/\bserif$/.test(family)) return 'serif';
    }

    // Fall back to generic keywords in computed font-family
    if (/\b(ui-monospace|monospace)\b/.test(computedText)) {
      return 'mono';
    }

    if (/\bsans-serif\b/.test(computedText)) {
      return 'sans';
    }

    if (/\bserif\b/.test(computedText.replace('sans-serif', ''))) {
      return 'serif';
    }

    // Check inline style and active-looking class hints only after computed
    // font-family has had a chance to classify the rendered typeface.
    if (/\bsans-serif\b/.test(styleText)) return 'sans';
    if (/\bsans\b(?!-serif)/.test(styleText)) return 'sans';
    if (/\bsans-serif\b/.test(fontHintClassText)) return 'sans';
    if (/\bsans\b(?!-serif)/.test(fontHintClassText)) return 'sans';

    // Check for serif (but not sans-serif) in class names and inline styles
    if (/\bserif\b/.test(fontHintClassText.replace('sans-serif', '')) ||
      /\bserif\b/.test(styleText.replace('sans-serif', ''))) {
      return 'serif';
    }

    // No explicit indicators found - don't mark this element
    return null;
  }

  // Track last walk element count (used to cap rechecks on large pages)
  var lastWalkElementCount = 0;
  // Threshold above which we skip timed rechecks (only keep document.fonts.ready)
  var LARGE_PAGE_ELEMENT_THRESHOLD = 5000;
  // Count time spent scanning, excluding timer delays and suspended tabs.
  var WALKER_RECHECK_BUDGET_MS = 100;
  // Yield after a short wall-clock budget rather than allowing thousands of
  // synchronous getComputedStyle calls in one task on long, dynamic pages.
  var WALKER_YIELD_BUDGET_MS = 8;
  // Popup polling can advance a yielded walk when Firefox suspends timers in
  // the source tab. Each continuation is shared by all types in that pass.
  var pendingElementWalkerChunks = {};
  var waitedForMinervaSections = false;
  var minervaWaitUntil = 0;

  function scheduleElementWalkerChunk(fontTypes, callback, delay) {
    var pending = true;
    var timerId;
    function resume() {
      if (!pending) return;
      pending = false;
      clearTimeout(timerId);
      fontTypes.forEach(function (ft) {
        if (pendingElementWalkerChunks[ft] === resume) delete pendingElementWalkerChunks[ft];
      });
      callback();
    }
    fontTypes.forEach(function (ft) { pendingElementWalkerChunks[ft] = resume; });
    timerId = setTimeout(resume, delay || 0);
  }

  function getElementWalkerRoots() {
    return isChatGpt ? AFFOSiteDetection.getVisibleChatGptContentRoots(document) : [document.body];
  }

  // Schedule delayed rechecks after initial walker completes
  // Catches lazy-loaded content and elements that appear after fonts finish loading
  function scheduleElementWalkerRechecks(fontTypes, workMs) {
    // Filter to types not already scheduled
    var toSchedule = fontTypes.filter(function (ft) {
      return !elementWalkerRechecksScheduled[ft];
    });
    if (toSchedule.length === 0) return;
    toSchedule.forEach(function (ft) { elementWalkerRechecksScheduled[ft] = true; });

    function recheck() {
      toSchedule.forEach(function (ft) { elementWalkerCompleted[ft] = false; });
      runElementWalkerAll(toSchedule);
    }

    var timedRecheckPending = false;
    // Once Minerva has wrapped its sections, the shared observer handles
    // reveals and insertions. Keep the safety pass for unobserved preflights.
    // Loading a face does not change the computed family list. Only skip
    // both passes for CSS targets without size measurements.
    if (currentOrigin.endsWith('.wikipedia.org') && sharedDomObserver &&
        document.body.matches('.skin-minerva.mf-collapsible-sections') &&
        document.querySelector('.mf-collapsible-content') &&
        toSchedule.every(function (ft) {
          return observedTmiCssTypes[ft] && !hasFontSizeScale(lastReappliedEntry && lastReappliedEntry[ft]);
        })) return;
    if (!isChatGpt && lastWalkElementCount < LARGE_PAGE_ELEMENT_THRESHOLD && workMs < WALKER_RECHECK_BUDGET_MS) {
      timedRecheckPending = true;
      setTimeout(function () {
        timedRecheckPending = false;
        recheck();
      }, 700);
    } else {
      debugLog('[AFFO Content] Skipping timed walker rechecks for ' + currentOrigin + ' (' + lastWalkElementCount + ' elements)');
    }

    // An already-resolved FontFaceSet.ready promise would immediately trigger a
    // redundant second full walk. Recheck only while page fonts are still loading.
    if (document.fonts && document.fonts.status === 'loading' && document.fonts.ready) {
      document.fonts.ready.then(function () {
        // The pending safety pass will see these ready fonts too. Keep its
        // original timing so it still catches late hydration/lazy content.
        if (!timedRecheckPending) recheck();
      }).catch(function () { });
    }
  }

  // Unified element walker — classifies all requested font types in a single DOM pass
  // Uses chunked processing to avoid blocking the main thread on large pages
  // Returns a Promise that resolves with markedCounts when the walk finishes
  function runElementWalkerAll(fontTypes) {
    if (usesHybridInlineTmiSelectors()) {
      debugLog('[AFFO Content] Skipping element walker because hybrid inline selectors own x.com targeting');
      return Promise.resolve({});
    }
    // Filter to types not already completed
    var typesToWalk = fontTypes.filter(function (ft) {
      return !elementWalkerCompleted[ft];
    });
    if (typesToWalk.length === 0) {
      debugLog('[AFFO Content] All requested font types already walked, skipping');
      return Promise.resolve({});
    }

    // In-flight coalescing: if all requested types already have an in-flight promise, return it
    var allInFlight = typesToWalk.every(function (ft) { return elementWalkerInFlight[ft]; });
    if (allInFlight) {
      debugLog('[AFFO Content] All requested types already in-flight, coalescing');
      return elementWalkerInFlight[typesToWalk[0]];
    }

    var promise = new Promise(function (resolve) {
      try {
        resetFixedPositionUiCache();
        var typeSet = {};
        typesToWalk.forEach(function (ft) { typeSet[ft] = true; });

        debugLog('[AFFO Content] Starting unified element walker for: ' + typesToWalk.join(', '));
        var startTime = performance.now();
        var workMs = 0;
        // Minerva wraps and collapses article sections asynchronously. Style
        // the lead immediately, then pause once at the first article heading.
        var waitForSections = !waitedForMinervaSections && currentOrigin.endsWith('.wikipedia.org') &&
          document.body.matches('.skin-minerva.mf-collapsible-sections') &&
          !document.querySelector('.mf-collapsible-content');
        var sectionBoundary = null;
        if (waitForSections) minervaWaitUntil = getAffoNow() + 1500;

        // Don't clear markers upfront — update them incrementally during the walk.
        // This prevents the "revert flash" where markers are cleared synchronously
        // but re-applied chunk-by-chunk with setTimeout(0) delays in between.

        // Walk elements that can actually own TMI text. Avoid node.textContent
        // here; reading full subtrees in TreeWalker.acceptNode is expensive on
        // large pages because it happens for every element.
        var filter = {
          acceptNode: function (node) {
            if (isTmiPrunedSubtreeRoot(node)) return NodeFilter.FILTER_REJECT;
            if (waitForSections && node.tagName === 'H2' && node.closest('.mw-parser-output')) {
              sectionBoundary = node;
              return NodeFilter.FILTER_ACCEPT;
            }
            return elementMayOwnTmiText(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
          }
        };
        var roots = getElementWalkerRoots();
        var rootIndex = 0;
        var walker = null;

        var totalElements = 0;
        var markedCounts = {};
        typesToWalk.forEach(function (ft) { markedCounts[ft] = 0; });

        function waitForMinervaSections() {
          waitedForMinervaSections = true;
          minervaWaitUntil = getAffoNow() + 1500;
          function resume() {
            if (getAffoNow() < minervaWaitUntil && !document.querySelector('.mf-collapsible-content')) {
              scheduleElementWalkerChunk(typesToWalk, resume, 100);
              return;
            }
            minervaWaitUntil = 0;
            // The heading may have moved or been replaced during setup.
            walker = null;
            rootIndex = 0;
            totalElements = 0;
            typesToWalk.forEach(function (ft) { markedCounts[ft] = 0; });
            resetFixedPositionUiCache();
            processChunk();
          }
          scheduleElementWalkerChunk(typesToWalk, resume, 100);
        }

        function processChunk() {
          var chunkStartedAt = getAffoNow();
          var writes = [];
          while (walker || rootIndex < roots.length) {
            if (!walker) walker = document.createTreeWalker(roots[rootIndex++], NodeFilter.SHOW_ELEMENT, filter);
            var element = walker.nextNode();
            if (!element) {
              walker = null;
              continue;
            }
            if (element === sectionBoundary) {
              waitForSections = false;
              minervaWaitUntil = 0;
              sectionBoundary = null;
              if (!document.querySelector('.mf-collapsible-content')) {
                writes.forEach(function (write) { write(); });
                workMs += getAffoNow() - chunkStartedAt;
                waitForMinervaSections();
                return;
              }
            }
            // Reject out-of-scope text before reading computed styles.
            if (isInsideChatGptContent(element)) {
              // Use the same computed style for visibility and font classification.
              try {
                var cs = window.getComputedStyle(element);
              } catch (_) { cs = null; }
              if (cs && (element.tagName === 'BODY' || (cs.display !== 'none' && cs.visibility !== 'hidden'))) {
                totalElements++;
                markElementForTypes(element, cs, typeSet, markedCounts, writes);
              }
            }
            if (getAffoNow() - chunkStartedAt >= WALKER_YIELD_BUDGET_MS) {
              writes.forEach(function (write) { write(); });
              workMs += getAffoNow() - chunkStartedAt;
              scheduleElementWalkerChunk(typesToWalk, processChunk);
              return;
            }
          }
          writes.forEach(function (write) { write(); });
          workMs += getAffoNow() - chunkStartedAt;
          finishWalk();
        }

        function finishWalk() {
          if (waitForSections) minervaWaitUntil = 0;
          lastWalkElementCount = totalElements;
          var endTime = performance.now();
          var duration = (endTime - startTime).toFixed(2);
          var summary = typesToWalk.map(function (ft) { return ft + ':' + markedCounts[ft]; }).join(', ');
          debugLog('[AFFO Content] Unified walker completed in ' + duration + 'ms: ' + totalElements + ' elements, marked ' + summary);

          typesToWalk.forEach(function (ft) { elementWalkerCompleted[ft] = true; });

          // Schedule delayed rechecks for lazy-loaded content
          scheduleElementWalkerRechecks(typesToWalk, workMs);
          reapplyActiveFontSizeScales(typesToWalk);
          resolve(markedCounts);
        }

        processChunk();
      } catch (e) {
        console.error('[AFFO Content] Unified element walker failed:', e);
        resolve({});
      }
    });

    // An early walk can finish inside the Promise constructor before the
    // cache is populated. Retire it after registration, never a newer walk.
    typesToWalk.forEach(function (ft) { elementWalkerInFlight[ft] = promise; });
    promise.then(function () {
      typesToWalk.forEach(function (ft) {
        if (elementWalkerInFlight[ft] === promise) delete elementWalkerInFlight[ft];
      });
    });

    return promise;
  }

  // Single-type wrapper (for runtime messages and individual type calls)
  function runElementWalker(fontType) {
    return runElementWalkerAll([fontType]);
  }

  function resetWalkerStateForEntry(entry) {
    ['serif', 'sans', 'mono'].forEach(function (ft) {
      if (!entry || !entry[ft]) return;
      elementWalkerCompleted[ft] = false;
      elementWalkerRechecksScheduled[ft] = false;
      delete elementWalkerInFlight[ft];
    });
  }

  function getActiveTmiFontTypes(entry) {
    return ['serif', 'sans', 'mono'].filter(function (ft) {
      return hasMeaningfulFontConfig(entry && entry[ft]);
    });
  }

  function createTmiWalkerPromiseForEntry(entry) {
    var activeTmiTypes = getActiveTmiFontTypes(entry);
    if (usesHybridInlineTmiSelectors()) {
      debugLog('[AFFO Content] Hybrid inline selectors own x.com TMI targeting; skipping element walker');
      return null;
    }
    return activeTmiTypes.length > 0 ? runElementWalkerAll(activeTmiTypes) : null;
  }

  function panelCss(config, rules) {
    var lines = rules.map(function (rule) {
      var css = rule.selector + ' { ' + rule.declarations + '; }';
      return rule.layered ? '@layer affo-text { ' + css + ' }' : css;
    });
    if (config.fontFaceRule) lines.unshift(config.fontFaceRule);
    return lines.join('\n');
  }

  function applyPanelRules(fontType, config, rules) {
    var id = 'a-font-face-off-style-' + fontType;
    var node = document.getElementById(id);
    // Reserve first layer priority without moving normal rules away from
    // the end of the head. Manifest styles can come after author CSS.
    if (rules.some(function (rule) { return rule.layered; }) && !textLayerOrder?.isConnected) {
      textLayerOrder = document.createElement('style');
      textLayerOrder.textContent = '@layer affo-text;';
      document.head.prepend(textLayerOrder);
    }
    var previous = panelStyles.get(node);
    var sheet = node && node.sheet;
    function declarationBlock(rule, i) {
      var block = sheet.cssRules[i];
      return rule.layered ? block.cssRules?.[0]?.style : block.style;
    }
    if (previous && sheet && previous.sheet === sheet && !config.fontFaceRule && !previous.config.fontFaceRule &&
        previous.rules.length === rules.length && sheet.cssRules.length === rules.length &&
        rules.every(function (rule, i) {
          return previous.rules[i].selector === rule.selector &&
            previous.rules[i].layered === rule.layered && declarationBlock(rule, i);
        })) {
      rules.forEach(function (rule, i) {
        if (previous.rules[i].declarations !== rule.declarations) {
          declarationBlock(rule, i).cssText = rule.declarations;
        }
      });
    } else if (previous) {
      // A new selector group needs a reparse but can keep its cascade position.
      node.textContent = panelCss(config, rules);
    } else {
      if (node) node.remove();
      node = document.createElement('style');
      node.id = id;
      node.textContent = panelCss(config, rules);
      document.head.appendChild(node);
    }
    panelStyles.set(node, { sheet: node.sheet, config, rules });
    ensureStyleOrderChaser();
  }

  function panelIsCurrent(entry, type, config) {
    if (isResolvedSrouletteCssTarget(entry, type) ||
        (hasFontSizeScale(config) && !fontSizeScaleConfigs[type])) return false;
    var current;
    if (shouldUseInlineApply()) {
      current = inlineConfigs[type] && inlineConfigs[type].fontConfig;
    } else {
      var node = document.getElementById('a-font-face-off-style-' + type);
      var applied = panelStyles.get(node);
      if (!applied || !node.sheet || applied.sheet !== node.sheet) return false;
      current = applied.config;
    }
    return !!current && JSON.stringify(current) === JSON.stringify(config);
  }

  function applyReadyFontConfig(entry, fontConfig, fontType, rules, walkerPromise) {
    var scopeGeneration = pathScopeGeneration;
    var readinessPromise = fontConfig.fontName
      ? waitForConfiguredFontReady(fontConfig, fontType)
      : Promise.resolve();
    var readinessForApply = new Promise(function (resolve) {
      var settled = false;
      var timeoutId = setTimeout(function () {
        finish(new Error('Timed out waiting to apply ' + fontConfig.fontName));
      }, FONT_APPLY_FAIL_OPEN_TIMEOUT_MS);

      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        resolve({ ready: !error, error: error || null });
      }

      readinessPromise.then(function () { finish(); }).catch(finish);
    });

    // TMI CSS can exist before its marker attributes. As the chunked walker
    // marks elements, the rule begins matching incrementally; its completion
    // must not be a prerequisite for restoring the saved configuration.
    if (walkerPromise) {
      walkerPromise.catch(function (error) {
        debugWarn(`[AFFO Content] ${fontType} element walker failed after CSS apply:`, error);
      });
    }

    return readinessForApply.then(async function (readiness) {
      // Another panel can change while this face is loading. A newer
      // request for this same panel (including removal) takes precedence.
      if (scopeGeneration !== pathScopeGeneration || !lastReappliedEntry ||
          (lastReappliedEntry !== entry && JSON.stringify(lastReappliedEntry[fontType]) !== JSON.stringify(fontConfig))) return false;
      if (!readiness.ready) {
        debugWarn(`[AFFO Content] ${fontType} font was not ready; applying configured CSS with browser fallback:`, readiness.error);
      }
      var viewportAnchor = getPreparedFontSwapAnchor(fontType) ||
        AFFOFontSwapUtils.captureViewportAnchor(document, window);

      const inline = shouldUseInlineApply();
      if (rules.length || fontConfig.fontFaceRule || (inline && fontType === 'body' && hasFontSizeScale(fontConfig))) {
        if (inline) {
          if (walkerPromise) await walkerPromise;
          if (!await applyInlineStyles(fontConfig, fontType)) return false;
        } else {
          if (isResolvedSrouletteCssTarget(entry, fontType)) {
            requestSrouletteCssInsert(fontType, panelCss(fontConfig, rules));
          } else {
            applyPanelRules(fontType, fontConfig, rules);
          }
          applyFontSizeScale(fontConfig, fontType);
        }
      } else {
        // A scale-only Body setting must retire any previous font rules.
        document.getElementById('a-font-face-off-style-' + fontType)?.remove();
        applyFontSizeScale(fontConfig, fontType);
      }

      if (lastReappliedEntry?.[fontType]?.fontName === fontConfig.fontName) {
        appliedFamilies.set(fontType, fontConfig.fontName);
        scheduleFontCleanup();
      }
      return AFFOFontSwapUtils.restoreViewportAnchorAfterLayout(viewportAnchor, window);
    }).catch(function (error) {
      debugWarn(`[AFFO Content] ${fontType} CSS apply failed:`, error);
      return false;
    });
  }

  // Helper function to reapply fonts from a given entry (used by storage listener and page load)
  function reapplyStoredFontsFromEntry(entry, options) {
    try {
      if (!(options && options.skipDuplicateCheck) && shouldSkipDuplicateEntryReapply(entry, 'stored-font entry')) return;
      // A panel entering or leaving X can transfer ownership of existing
      // nodes. Remove previous axes and scale markers before reassigning them.
      if (lastReappliedEntry && usesHybridInlineTmiSelectors() &&
          ['serif', 'sans', 'mono'].some(function (type) {
            return hasMeaningfulFontConfig(lastReappliedEntry[type]) !== hasMeaningfulFontConfig(entry[type]);
          })) {
        inlineConfigs = {};
        cleanupSharedInlineInfra();
        clearAllFontSizeScales();
        restoreProtectedInlineStyles();
      }
      lastReappliedEntry = entry || null;
      for (const type of appliedFamilies.keys()) {
        if (!entry?.[type]?.fontName) appliedFamilies.delete(type);
      }
      scheduleFontCleanup();
      syncSrouletteCssTrackingForEntry(entry);
      syncObservedTmiCssTypesFromEntry(entry);
      clearFontSizeScalesNotInEntry(entry);
      // Only storage edits can reuse an applied panel. Startup, scope
      // transitions and explicit refreshes must be able to rebuild everything.
      var changed = {};
      ['body', 'serif', 'sans', 'mono'].forEach(function (fontType) {
        var config = entry[fontType];
        if (!hasMeaningfulFontConfig(config)) return;
        if (options && options.storageEdit && panelIsCurrent(entry, fontType, config)) return;
        changed[fontType] = config;
      });
      globalThis.AFFOTextProtection.setActive('panels', ['body', 'serif', 'sans', 'mono'].some(type => hasMeaningfulFontConfig(entry[type])));
      var walker = createTmiWalkerPromiseForEntry(changed);
      Object.keys(changed).forEach(function (fontType) {
        var config = changed[fontType];
        applyReadyFontConfig(entry, config, fontType, buildPanelRules(config, fontType),
          fontType === 'body' ? null : walker);
      });
    } catch (e) {
      console.error('[AFFO Content] Error reapplying fonts from storage change:', e);
    }
  }

  // Listen for custom font loaded events on other inline domains.
  try {
    document.addEventListener('affo-custom-font-loaded', function (event) {
      if (isXCom) return;
      debugLog(`[AFFO Content] Custom font loaded event received:`, event.detail.fontName);

      function reapplyCustomFontEntry(entry) {
        if (!entry) return;
        ['body', 'serif', 'sans', 'mono'].forEach(function (fontType) {
          var fontConfig = entry[fontType];
          if (fontConfig && fontConfig.fontName === event.detail.fontName) {
            elementLog(`Re-applying ${fontType} styles after custom font ${event.detail.fontName} loaded`);

            if (shouldUseInlineApply()) {
              // For Third Man In mode, run element walker first if needed
              if (!usesHybridInlineTmiSelectors() && (fontType === 'serif' || fontType === 'sans' || fontType === 'mono')) {
                runElementWalker(fontType);
              }
              applyInlineStyles(fontConfig, fontType);
            }
          }
        });
      }

      if (lastReappliedEntry) {
        reapplyCustomFontEntry(lastReappliedEntry);
        return;
      }

      // Fallback for pages that applied a concrete stored font before this listener cached it.
      browser.storage.local.get('affoApplyMap').then(function (data) {
        var map = data && data.affoApplyMap ? data.affoApplyMap : {};
        var entry = globalThis.AFFOScopeUtils.getEntry(map, location);
        reapplyCustomFontEntry(entry);
      }).catch(function (e) {
        debugLog(`[AFFO Content] Error re-applying styles after custom font load:`, e);
      });
    });
  } catch (e) {
    debugLog(`[AFFO Content] Error setting up custom font loaded listener:`, e);
  }

  // Initialize: Load consolidated storage and reapply stored fonts
  try {
    if (!window || !window.location || !/^https?:/.test(location.protocol)) return;
    var origin = location.hostname;

    Promise.resolve(startupSettings).then(function (data) {
      var map = data && data.affoApplyMap ? data.affoApplyMap : {};
      var entry = globalThis.AFFOScopeUtils.getEntry(map, location);
      activePathScope = globalThis.AFFOScopeUtils.resolveKey(map, location);
      configureActiveLineChange(map);
      if (!entry) {
        // Only a repeated injection can inherit styles on this document.
        // Storage removals and SPA scope changes have their own cleanup paths.
        if (reinjected) {
          lastReappliedEntry = null;
          clearAppliedFamilies();
          requestSrouletteCssRemoval();
          clearObservedTmiCssTypes();
          refreshSharedTmiCssObserver();
          clearAllFontSizeScales();
          // Clean up all stale styles if no entry exists
          ['a-font-face-off-style-body', 'a-font-face-off-style-serif', 'a-font-face-off-style-sans', 'a-font-face-off-style-mono'].forEach(function (id) { try { var n = document.getElementById(id); if (n) n.remove(); } catch (e) { } });
          removeSubstackRouletteEnhancements();
          maybeStopStyleOrderChaser();
        }

        if (getIsSubstack() && substackRouletteEnabled && substackRouletteLineChangeEnabled) {
          applySubstackRouletteBeige();
          applySubstackRouletteLayout();
          return;
        }

        // --- Substack Roulette ---
        // Only meaningful on Substack documents; skip all setup (closure,
        // DOMContentLoaded listener, timer) on the vast majority of pages that
        // aren't Substack. getIsSubstack() is cheap and memoized.
        var rouletteEnabled = data.affoSubstackRoulette !== false; // default true
        var rouletteSerif = Array.isArray(data.affoSubstackRouletteSerif) ? data.affoSubstackRouletteSerif : [];
        var rouletteSans = Array.isArray(data.affoSubstackRouletteSans) ? data.affoSubstackRouletteSans : [];
        var favorites = data.affoFavorites || {};

        if (getIsSubstack() && rouletteEnabled && rouletteSerif.length >= 1 && rouletteSans.length >= 1) {
          function trySubstackRoulette() {
            if (!getIsSubstack()) return;

            // Pick random serif and sans from checked favorites
            var serifName = rouletteSerif[Math.floor(Math.random() * rouletteSerif.length)];
            var sansName = rouletteSans[Math.floor(Math.random() * rouletteSans.length)];
            var serifConfig = favorites[serifName];
            var sansConfig = favorites[sansName];

            if (!serifConfig || !serifConfig.fontName) return;
            if (!sansConfig || !sansConfig.fontName) return;

            debugLog('[AFFO Content] Substack Roulette: applying serif=' + serifConfig.fontName + ', sans=' + sansConfig.fontName);

            // Resolve css2 URLs before applying so first paint gets the metadata-derived URL.
            resolveCss2UrlsForEntry({ serif: serifConfig, sans: sansConfig }).then(function () {
              substackRouletteActive = true;
              syncSubstackRouletteBeige();
              applySubstackRouletteLayout();
              // Apply via existing TMI path
              reapplyStoredFontsFromEntry({ serif: serifConfig, sans: sansConfig });
              scheduleSubstackRouletteDimming();

              // Set up SPA navigation hooks for roulette TMI fonts
              if (!shouldUseInlineApply()) {
                function reapplyRouletteAfterNavigation() {
                  try {
                    SUBSTACK_ROULETTE_CSS_TARGETS.forEach(function (ft) {
                      elementWalkerCompleted[ft] = false;
                      elementWalkerRechecksScheduled[ft] = false;
                    });
                    runElementWalkerAll(SUBSTACK_ROULETTE_CSS_TARGETS);
                    scheduleSubstackRouletteDimming();
                  } catch (_) { }
                }
                registerSpaHandler(reapplyRouletteAfterNavigation);
              }
            });
          }

          // Store for Wait For It manual trigger
          pendingSubstackRoulette = trySubstackRoulette;

          // Wait For It domains skip auto-roulette; applied on demand via toolbar long-press.
          if (!waitForItDomains.includes(currentOrigin)) {
            if (document.readyState === 'loading') {
              document.addEventListener('DOMContentLoaded', trySubstackRoulette);
            } else {
              setTimeout(trySubstackRoulette, 100);
            }
          }
        }

        return;
      }

      var effectiveEntry = materializeSrouletteEntry(entry, data);

      // Content script handles cleanup AND reapplies stored fonts on page load
      debugLog(`[AFFO Content] Reapplying stored fonts for origin: ${origin}`, effectiveEntry);
      removeSubstackRouletteEnhancements();

      // Remove style elements for fonts that are not applied
      if (!effectiveEntry.body) {
        try { var s3 = document.getElementById('a-font-face-off-style-body'); if (s3) s3.remove(); } catch (e) { }
      }
      if (!effectiveEntry.serif) {
        try { var s = document.getElementById('a-font-face-off-style-serif'); if (s) s.remove(); } catch (e) { }
      }
      if (!effectiveEntry.sans) {
        try { var s2 = document.getElementById('a-font-face-off-style-sans'); if (s2) s2.remove(); } catch (e) { }
      }
      if (!effectiveEntry.mono) {
        try { var s4 = document.getElementById('a-font-face-off-style-mono'); if (s4) s4.remove(); } catch (e) { }
      }

      // Reapply stored fonts on page load - wait for DOM to be ready
      function reapplyStoredFonts() {
        try {
          reapplyStoredFontsFromEntry(effectiveEntry);
        } catch (e) {
          console.error('[AFFO Content] Error reapplying fonts:', e);
        }
      }

      // Reapply immediately — font fetching continues from the document-start preload,
      // while the visible CSS swap waits until the configured face is ready.
      // Wait For It domains skip auto-reapply; fonts applied on demand via toolbar long-press.
      if (!waitForItDomains.includes(currentOrigin)) {
        reapplyStoredFonts();
        // Parsing can populate elements that were empty during the early pass.
        // Preserve existing markers so replacement fonts are not reclassified.
        if (startBeforeParsing && document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', function () {
            if (!lastReappliedEntry) return;
            var types = getActiveTmiFontTypes(lastReappliedEntry);
            types.forEach(function (ft) { elementWalkerCompleted[ft] = false; });
            runElementWalkerAll(types).then(function () {
              // New markers activate CSS automatically. Inline owners need
              // a write pass even when the early viewport sample was intact.
              if (inlineConfigs.body || types.some(function (ft) { return inlineConfigs[ft]; })) reapplyAllInlineStyles();
            });
            if (!inlineConfigs.body) reapplyActiveFontSizeScales(['body']);
          }, { once: true });
        }
      }

      // Set up SPA navigation hooks for normal TMI mode (non-inline-apply domains)
      // On SPA nav, reset walker completion flags so TMI elements get re-marked
      var hasTmiEntries = effectiveEntry.serif || effectiveEntry.sans || effectiveEntry.mono;
      if (hasTmiEntries && !shouldUseInlineApply()) {
        function reapplyTmiAfterNavigation() {
          try {
            var activeTmiTypes = ['serif', 'sans', 'mono'].filter(function (ft) { return !!effectiveEntry[ft]; });
            activeTmiTypes.forEach(function (ft) {
              elementWalkerCompleted[ft] = false;
              elementWalkerRechecksScheduled[ft] = false;
            });
            runElementWalkerAll(activeTmiTypes);
          } catch (_) { }
        }
        registerSpaHandler(reapplyTmiAfterNavigation);
      }
    }).catch(function () { });
    startupSettings = null;
  } catch (e) { }

  // History APIs run in the page realm on some browsers, so the background also
  // signals URL changes. Compare resolved keys to avoid touching same-scope navigation.
  function restoreProtectedInlineElement(el) {
    var originals = el.__affoOriginalInline;
    clearAffoProtection(el, true);
    if (originals) originals.forEach(function (value, prop) {
      if (value[0]) el.style.setProperty(prop, value[0], value[1]);
      else el.style.removeProperty(prop);
    });
    delete el.__affoOriginalInline;
  }

  function restoreProtectedInlineStyles() {
    document.querySelectorAll('[data-affo-protected], [data-affo-color]').forEach(restoreProtectedInlineElement);
  }

  async function refreshPathScope() {
    var data = await browser.storage.local.get('affoApplyMap');
    var map = data.affoApplyMap || {};
    var key = globalThis.AFFOScopeUtils.resolveKey(map, location);
    configureActiveLineChange(map);
    if (key === activePathScope) return;
    activePathScope = key;
    var generation = ++pathScopeGeneration;
    var response = await sendBackgroundMessage({ type: 'affoClearPageCss' });
    if (!response || !response.success) throw new Error('Could not clear previous directory CSS');
    if (generation !== pathScopeGeneration) return;
    inlineConfigs = {};
    cleanupSharedInlineInfra();
    clearAllFontSizeScales();
    clearObservedTmiCssTypes();
    cleanupSharedTmiCssObserver();
    removeSubstackRouletteEnhancements();
    ['body', 'serif', 'sans', 'mono'].forEach(function (type) {
      var style = document.getElementById('a-font-face-off-style-' + type);
      if (style) style.remove();
    });
    restoreProtectedInlineStyles();
    lastReappliedEntry = null;
    clearAppliedFamilies();
    var entry = globalThis.AFFOScopeUtils.getEntry(map, location);
    if (!entry || waitForItDomains.includes(currentOrigin)) return;
    var effective = await resolveSrouletteEntry(entry);
    if (generation !== pathScopeGeneration) return;
    resetWalkerStateForEntry(effective);
    reapplyStoredFontsFromEntry(effective);
  }

  registerSpaHandler(function () { refreshPathScope().catch(debugWarn); });

  // Storage change listener - only handles cleanup
  try {
    browser.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      try {
        var origin = location.hostname;
        if (changes.affoLocalFonts) {
          localFontNames = normalizeLocalFontsValue(changes.affoLocalFonts.newValue || []);
        }
        var ignoreCommentsMembershipChanged = false;
        if (changes.affoIgnoreCommentsDomains) {
          var oldIgnoreList = Array.isArray(changes.affoIgnoreCommentsDomains.oldValue) ? changes.affoIgnoreCommentsDomains.oldValue : [];
          var newIgnoreList = Array.isArray(changes.affoIgnoreCommentsDomains.newValue) ? changes.affoIgnoreCommentsDomains.newValue : [];
          ignoreCommentsDomains = newIgnoreList;
          ignoreCommentsMembershipChanged = oldIgnoreList.includes(origin) !== newIgnoreList.includes(origin);
        }
        var substackBeigeMembershipChanged = false;
        if (changes.affoSubstackRouletteBeigeDisabledDomains) {
          var oldBeigeDisabledList = Array.isArray(changes.affoSubstackRouletteBeigeDisabledDomains.oldValue) ? changes.affoSubstackRouletteBeigeDisabledDomains.oldValue : [];
          var newBeigeDisabledList = Array.isArray(changes.affoSubstackRouletteBeigeDisabledDomains.newValue) ? changes.affoSubstackRouletteBeigeDisabledDomains.newValue : [];
          substackRouletteBeigeDisabledDomains = newBeigeDisabledList;
          substackBeigeMembershipChanged = oldBeigeDisabledList.includes(origin) !== newBeigeDisabledList.includes(origin);
        }
        var rouletteKeysChanged = !!(
          changes.affoSubstackRoulette ||
          changes.affoSubstackRouletteSerif ||
          changes.affoSubstackRouletteSans ||
          changes.affoSubstackRouletteLineChangeEnabled ||
          changes.affoSubstackRouletteLineChangeRules ||
          changes.affoFavorites
        );
        if (changes.affoSubstackRoulette) substackRouletteEnabled = changes.affoSubstackRoulette.newValue !== false;
        if (changes.affoSubstackRouletteLineChangeEnabled) {
          substackRouletteLineChangeEnabled = changes.affoSubstackRouletteLineChangeEnabled.newValue !== false;
        }
        if (changes.affoSubstackRouletteLineChangeRules) {
          substackRouletteLineChangeRules = changes.affoSubstackRouletteLineChangeRules.newValue;
        }
        const refreshPools = !!(changes.affoSubstackRoulette || changes.affoSubstackRouletteSerif ||
          changes.affoSubstackRouletteSans || changes.affoFavorites);
        if (!changes.affoApplyMap) {
          if (substackBeigeMembershipChanged && !rouletteKeysChanged) {
            if (getIsSubstack() && substackRouletteActive) {
              syncSubstackRouletteBeige();
            }
            return;
          }
          if (ignoreCommentsMembershipChanged) {
            browser.storage.local.get(['affoApplyMap']).then(function (data) {
              try {
                var map = data && data.affoApplyMap ? data.affoApplyMap : {};
                var entry = globalThis.AFFOScopeUtils.getEntry(map, location);
                if (rouletteKeysChanged) configureActiveLineChange(map, refreshPools);

                ['a-font-face-off-style-body', 'a-font-face-off-style-serif', 'a-font-face-off-style-sans', 'a-font-face-off-style-mono'].forEach(function (id) {
                  try {
                    var node = document.getElementById(id);
                    if (node) node.remove();
                  } catch (_) { }
                });
                removeSubstackRouletteEnhancements();

                if (!entry) {
                  lastReappliedEntry = null;
                  clearAppliedFamilies();
                  requestSrouletteCssRemoval();
                  clearAllFontSizeScales();
                  if (getIsSubstack() && pendingSubstackRoulette) {
                    resetWalkerStateForEntry({ serif: true, sans: true });
                    pendingSubstackRoulette();
                  } else {
                    maybeStopStyleOrderChaser();
                  }
                  return;
                }

                resolveSrouletteEntry(entry).then(function (effectiveEntry) {
                  resetWalkerStateForEntry(effectiveEntry);
                  reapplyStoredFontsFromEntry(effectiveEntry);
                });
              } catch (_) { }
            }).catch(function () { });
            return;
          }
          if (!rouletteKeysChanged) return;
          browser.storage.local.get(['affoApplyMap', 'affoSubstackRoulette', 'affoSubstackRouletteSerif', 'affoSubstackRouletteSans', 'affoSubstackRouletteLineChangeEnabled', 'affoSubstackRouletteLineChangeRules', 'affoSubstackRouletteBeigeDisabledDomains', 'affoFavorites']).then(function (data) {
            try {
              var map = data && data.affoApplyMap ? data.affoApplyMap : {};
              var entry = globalThis.AFFOScopeUtils.getEntry(map, location);
              configureActiveLineChange(map, refreshPools);
              if (entry && hasSrouletteIntent(entry)) {
                ['a-font-face-off-style-serif', 'a-font-face-off-style-sans', 'a-font-face-off-style-mono'].forEach(function (id) {
                  try {
                    var node = document.getElementById(id);
                    if (node) node.remove();
                  } catch (_) { }
                });
                removeSubstackRouletteEnhancements();

                var effectiveEntry = materializeSrouletteEntry(entry, data);
                resetWalkerStateForEntry(effectiveEntry);
                reapplyStoredFontsFromEntry(effectiveEntry);
                return;
              }
              if (!getIsSubstack() || entry) return;
              if (substackRouletteEnabled && substackRouletteLineChangeEnabled) {
                substackRouletteActive = false;
                removeSubstackRouletteDimming();
                applySubstackRouletteBeige();
                applySubstackRouletteLayout();
                return;
              }
              substackRouletteBeigeDisabledDomains = Array.isArray(data.affoSubstackRouletteBeigeDisabledDomains) ? data.affoSubstackRouletteBeigeDisabledDomains : [];
              var rouletteEnabled = data.affoSubstackRoulette !== false;
              var rouletteSerif = Array.isArray(data.affoSubstackRouletteSerif) ? data.affoSubstackRouletteSerif : [];
              var rouletteSans = Array.isArray(data.affoSubstackRouletteSans) ? data.affoSubstackRouletteSans : [];
              var favorites = data.affoFavorites || {};
              if (!rouletteEnabled || rouletteSerif.length < 1 || rouletteSans.length < 1) {
                removeSubstackRouletteEnhancements();
                return;
              }
              var serifName = rouletteSerif[Math.floor(Math.random() * rouletteSerif.length)];
              var sansName = rouletteSans[Math.floor(Math.random() * rouletteSans.length)];
              var serifConfig = favorites[serifName];
              var sansConfig = favorites[sansName];
              if (!serifConfig || !serifConfig.fontName || !sansConfig || !sansConfig.fontName) {
                removeSubstackRouletteEnhancements();
                return;
              }
              substackRouletteActive = true;
              syncSubstackRouletteBeige();
              applySubstackRouletteLayout();
              reapplyStoredFontsFromEntry({ serif: serifConfig, sans: sansConfig });
              scheduleSubstackRouletteDimming();
            } catch (_) { }
          }).catch(function () { });
          return;
        }
        var oldMap = changes.affoApplyMap.oldValue || {};
        var newMap = changes.affoApplyMap.newValue || {};
        var oldEntry = globalThis.AFFOScopeUtils.getEntry(oldMap, location);
        var entry = globalThis.AFFOScopeUtils.getEntry(newMap, location);
        configureActiveLineChange(newMap, refreshPools);
        if (globalThis.AFFOScopeUtils.resolveKey(newMap, location) !== activePathScope) {
          refreshPathScope().catch(debugWarn);
          return;
        }

        // Skip if this origin's config didn't actually change
        if (JSON.stringify(oldEntry) === JSON.stringify(entry)) {
          debugLog(`[AFFO Content] Storage changed but origin ${origin} config unchanged, skipping`);
          return;
        }

        debugLog(`[AFFO Content] Storage changed for origin ${origin}`);

        function removeExistingAffoStylesForStorageChange(nextEntry) {
          ['body', 'serif', 'sans', 'mono'].forEach(function (fontType) {
            if (hasMeaningfulFontConfig(nextEntry && nextEntry[fontType])) return;
            delete inlineConfigs[fontType];
            var id = 'a-font-face-off-style-' + fontType;
            try {
              var n = document.getElementById(id);
              if (n) {
                debugLog(`[AFFO Content] Removing existing style element:`, id);
                n.remove();
              }
            } catch (e) { }
          });
          removeSubstackRouletteEnhancements();
        }

        // Apply fonts when storage changes (both immediate apply and reload persistence).
        // For duplicate apply/page-init races, do the duplicate check before
        // removing style elements so a coalesced no-op cannot leave the page unstyled.
        if (entry) {
          debugLog(`[AFFO Content] Entry found - reapplying fonts:`, entry);
          resolveSrouletteEntry(entry).then(function (effectiveEntry) {
            if (shouldSkipDuplicateEntryReapply(effectiveEntry, 'storage-change entry')) return;
            // Keep each currently visible AFFO face in place until its replacement
            // is ready; remove only font types that disappeared from the entry.
            removeExistingAffoStylesForStorageChange(effectiveEntry);
            reapplyStoredFontsFromEntry(effectiveEntry, { skipDuplicateCheck: true, storageEdit: !ignoreCommentsMembershipChanged });
          });
        } else {
          removeExistingAffoStylesForStorageChange();
          lastReappliedEntry = null;
          clearAppliedFamilies();
          requestSrouletteCssRemoval();
          clearObservedTmiCssTypes();
          refreshSharedTmiCssObserver();
          clearAllFontSizeScales();
          // The polling window can expire before the stored entry is deleted.
          if (shouldUseInlineApply()) {
            cleanupSharedInlineInfra();
            restoreProtectedInlineStyles();
          }
          debugLog(`[AFFO Content] No entry found - all fonts should be removed`);
          maybeStopStyleOrderChaser();
        }
      } catch (e) {
        console.error(`[AFFO Content] Error in storage change handler:`, e);
      }
    });
  } catch (e) {
    console.error(`[AFFO Content] Error setting up storage listener:`, e);
  }

  // Message listener - handles cleanup, readiness coordination, and walker requests.
  try {
    browser.runtime.onMessage.addListener(function (message, sender, sendResponse) {
      if (message.type === 'affoRefreshPathScope') {
        refreshPathScope().then(function () { sendResponse({ success: true }); }).catch(function (error) {
          sendResponse({ success: false, error: error.message });
        });
        return true;
      } else if (message.type === 'affoGetPageInfo') {
        sendResponse({
          ok: true,
          success: true,
          hostname: location.hostname,
          origin: location.hostname,
          href: location.href,
          isSubstack: getIsSubstack()
        });
      } else if (message.type === 'affoFilterFontSubsets') {
        try {
          var cssText = typeof message.cssText === 'string' ? message.cssText : '';
          var urls = Array.isArray(message.urls) ? message.urls.filter(function (url) { return typeof url === 'string'; }) : [];
          var entries = extractFontFaceEntries(cssText);
          var neededCodePoints = collectNeededCodePoints({ fresh: true });
          var maxUrls = (typeof message.maxUrls === 'number') ? message.maxUrls : undefined;
          var filteredUrls = AFFOFontFaceUtils.selectUrlsByUnicodeRange(urls, entries, neededCodePoints, { maxUrls: maxUrls });
          sendResponse({ ok: true, urls: filteredUrls, total: urls.length });
        } catch (error) {
          console.error('[AFFO Content] Error filtering font subsets:', error);
          sendResponse({ ok: false, error: error.message });
        }
      } else if (message.type === 'affoPrepareFontSwap') {
        var preparedType = message.fontType;
        if (['body', 'serif', 'sans', 'mono'].indexOf(preparedType) === -1) {
          sendResponse({ success: false, error: 'Invalid fontType: ' + preparedType });
        } else {
          preparePageFont(message.fontConfig || {}, preparedType).then(function () {
            capturePreparedFontSwapAnchor(preparedType);
            sendResponse({ success: true });
          }).catch(function (error) {
            sendResponse({ success: false, error: error.message });
          });
          return true;
        }
      } else if (message.type === 'affoRestoreFontSwap') {
        restorePreparedFontSwapAnchor(message.fontType).then(function (restored) {
          sendResponse({ success: true, restored: restored });
        });
        return true;
      } else if (message.type === 'applyFonts') {
        // All font application is now handled by popup insertCSS
        debugLog('Content script received applyFonts message - fonts applied by popup insertCSS');
        sendResponse({ success: true });
      } else if (message.type === 'resetFonts') {
        try {
          // Remove the font style element for this panel
          delete inlineConfigs[message.panelId];
          const styleId = 'a-font-face-off-style-' + message.panelId;
          const styleElement = document.getElementById(styleId);
          if (styleElement) {
            styleElement.remove();
            debugLog('Removed font styling for panel:', message.panelId);
          }
          sendResponse({ success: true });
        } catch (error) {
          console.error('Error resetting fonts:', error);
          sendResponse({ success: false, error: error.message });
        }
      } else if (message.type === 'runElementWalker') {
        var ft = message.fontType;
        if (ft === 'serif' || ft === 'sans' || ft === 'mono') {
          elementWalkerCompleted[ft] = false;
          runElementWalker(ft).then(function (markedCounts) {
            sendResponse({ success: true, markedCount: (markedCounts && markedCounts[ft]) || 0 });
          }).catch(function (e) {
            sendResponse({ success: false, error: e.message });
          });
          return true; // signal async sendResponse to Firefox
        } else {
          sendResponse({ success: false, error: 'Invalid fontType: ' + ft });
        }
      } else if (message.action === 'restoreOriginal') {
        try {
          lastReappliedEntry = null;
          clearAppliedFamilies();
          requestSrouletteCssRemoval();
          // Clean up shared inline-apply infrastructure
          inlineConfigs = {};
          cleanupSharedInlineInfra();
          clearObservedTmiCssTypes();
          cleanupSharedTmiCssObserver();
          clearAllFontSizeScales();

          // Remove all A Font Face-off CSS style elements
          ['a-font-face-off-style-body', 'a-font-face-off-style-serif', 'a-font-face-off-style-sans', 'a-font-face-off-style-mono'].forEach(function (id) {
            try {
              var element = document.getElementById(id);
              if (element) element.remove();
            } catch (e) { }
          });

          // Remove background-fetched Google Fonts styles and legacy links.
          try {
            document.querySelectorAll('[id^="a-font-face-off-style-"][id$="-link"]').forEach(function (fontSource) {
              fontSource.remove();
            });
          } catch (e) { }

          // Remove custom font @font-face style elements efficiently
          try {
            var allStyles = document.getElementsByTagName('style');
            for (var j = allStyles.length - 1; j >= 0; j--) {
              var style = allStyles[j];
              if (style.id && style.id.indexOf('affo-') === 0 && style.id.indexOf('-font') > 0) {
                style.remove();
              }
            }
          } catch (e) { }

          maybeStopStyleOrderChaser();

          // Remove any Third Man In data attributes
          try {
            document.querySelectorAll('[data-affo-font-type], [data-affo-original-font-type], [data-affo-was-bold]').forEach(function (el) {
              el.removeAttribute('data-affo-font-type');
              el.removeAttribute('data-affo-original-font-type');
              el.removeAttribute('data-affo-was-bold');
            });
          } catch (e) { }

          restoreProtectedInlineStyles();
          sendBackgroundMessage({ type: 'affoClearPageCss' }).then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
          return true;
        } catch (error) {
          console.error('Error restoring original:', error);
          sendResponse({ success: false, error: error.message });
        }
      }
    });
  } catch (e) {
    console.error(`[AFFO Content] Error setting up message listener:`, e);
  }

  // Element walker trigger from popup.js via executeScript → custom event bridge
  // (browser.tabs.sendMessage is unreliable from popup context in Firefox)
  window.__affoWalkerDone = {};
  document.addEventListener('affo-run-walker', function (evt) {
    var ft = evt.detail && evt.detail.fontType;
    if (ft === 'serif' || ft === 'sans' || ft === 'mono') {
      window.__affoWalkerDone[ft] = false;
      // Changing the replacement font doesn't invalidate the page's original
      // serif/sans/mono classification. Reuse completed or in-flight work.
      runElementWalker(ft).then(function (markedCounts) {
        window.__affoWalkerDone[ft] = { done: true, count: (markedCounts && markedCounts[ft]) || 0 };
      }).catch(function () {
        window.__affoWalkerDone[ft] = { done: true, count: 0 };
      });
    }
  });

  document.addEventListener('affo-continue-inline', function () {
    if (pendingInlineWorkChunk) pendingInlineWorkChunk();
  });

  document.addEventListener('affo-continue-walker', function (evt) {
    var ft = evt.detail && evt.detail.fontType;
    if (Object.prototype.hasOwnProperty.call(pendingElementWalkerChunks, ft)) {
      pendingElementWalkerChunks[ft]();
    }
  });

  // Stable font-swap bridge for popup.js. Like the walker bridge above, this
  // uses a DOM event plus a small result registry because direct popup-to-tab
  // messaging is not reliable in every Firefox popup context.
  window.__affoFontSwapDone = {};
  document.addEventListener('affo-prepare-font-swap', function (evt) {
    var detail = evt.detail || {};
    var fontType = detail.fontType;
    if (['body', 'serif', 'sans', 'mono'].indexOf(fontType) === -1) return;
    window.__affoFontSwapDone[fontType] = false;
    preparePageFont(detail.fontConfig || {}, fontType).then(function () {
      capturePreparedFontSwapAnchor(fontType);
      window.__affoFontSwapDone[fontType] = { done: true, success: true };
    }).catch(function (error) {
      window.__affoFontSwapDone[fontType] = {
        done: true,
        success: false,
        error: error && error.message ? error.message : String(error)
      };
    });
  });

  document.addEventListener('affo-restore-font-swap', function (evt) {
    var detail = evt.detail || {};
    var fontType = detail.fontType;
    var resultKey = 'restore-' + fontType;
    window.__affoFontSwapDone[resultKey] = false;
    restorePreparedFontSwapAnchor(fontType).then(function (restored) {
      window.__affoFontSwapDone[resultKey] = { done: true, success: true, restored: restored };
    });
  });

  // Wait For It: listen for custom event from left-toolbar.js to manually apply fonts
  document.addEventListener('affo-wait-for-it-apply', function () {
    browser.storage.local.get('affoApplyMap').then(function (data) {
      var map = data && data.affoApplyMap ? data.affoApplyMap : {};
      var entry = globalThis.AFFOScopeUtils.getEntry(map, location);
      if (entry) {
        debugLog('[AFFO Content] Wait For It: manually applying fonts for', location.hostname);
        resolveSrouletteEntry(entry).then(function (effectiveEntry) {
          reapplyStoredFontsFromEntry(effectiveEntry);
        });
      } else if (pendingSubstackRoulette) {
        debugLog('[AFFO Content] Wait For It: manually triggering Substack Roulette for', location.hostname);
        pendingSubstackRoulette();
      }
    }).catch(function () { });
  });

})().catch(function (error) {
  console.error('[AFFO Content] Initialization failed:', error);
});
