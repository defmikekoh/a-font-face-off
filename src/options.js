/* global AFFOAxisOverrides, AFFOMessaging, AFFOPageFontUtils */
/* Options page logic: manage known serif/sans lists and cloud sync (Google Drive / WebDAV) */
(function(){
  const GDRIVE_AUTH_STATUS_KEY = 'affoGDriveAuthStatus';
  const GDRIVE_RECONNECT_REQUIRED_STATE = 'reconnect_required';
  const MESSAGING_UNAVAILABLE_MESSAGE = 'Extension messaging is unavailable. If you just reloaded the temp add-on with web-ext, close this Options tab and open a fresh one, then try again.';
  let syncModalPrimaryAction = null;
  let syncUiPendingCount = 0;
  let pendingSyncLastSyncedText = '';

  function showSyncFailureModal(message, options = {}) {
    const overlay = document.getElementById('sync-failure-modal');
    const messageEl = document.getElementById('sync-failure-message');
    const retryBtn = document.getElementById('sync-failure-retry');
    const dismissBtn = document.getElementById('sync-failure-ignore');
    if (!overlay || !messageEl || !retryBtn || !dismissBtn) return;

    syncModalPrimaryAction = typeof options.action === 'function' ? options.action : null;
    messageEl.textContent = message || 'Unknown sync error';
    retryBtn.textContent = options.primaryLabel || 'Retry';
    retryBtn.disabled = !syncModalPrimaryAction;
    dismissBtn.textContent = options.dismissLabel || 'Dismiss';
    overlay.classList.add('show');
  }

  function hideSyncFailureModal() {
    const overlay = document.getElementById('sync-failure-modal');
    if (overlay) overlay.classList.remove('show');
    syncModalPrimaryAction = null;
  }

  async function runSyncModalPrimaryAction() {
    const action = syncModalPrimaryAction;
    hideSyncFailureModal();
    if (!action) return;
    try {
      await action();
    } catch (e) {
      await presentSyncFailureModal(e && e.message ? e.message : String(e), action);
    }
  }

  async function getGDriveReconnectStatus() {
    const data = await browser.storage.local.get(['affoSyncBackend', GDRIVE_AUTH_STATUS_KEY]);
    const status = data[GDRIVE_AUTH_STATUS_KEY];
    if (data.affoSyncBackend !== 'gdrive') return null;
    if (!status || status.state !== GDRIVE_RECONNECT_REQUIRED_STATE) return null;
    return status;
  }

  function buildGDriveReconnectDetail(status) {
    if (!status || typeof status !== 'object') {
      return 'Reconnect Google Drive to resume sync.';
    }
    const parts = [];
    if (status.detail) parts.push(status.detail);
    if (status.errorSubtype) parts.push(`subtype: ${status.errorSubtype}`);
    if (parts.length === 0) {
      return status.message || 'Reconnect Google Drive to resume sync.';
    }
    return `Google rejected the stored refresh token: ${parts.join('; ')}.`;
  }

  function getSyncSkippedMessage(res) {
    if (!res || !res.skipped) return '';
    if (res.reason === 'offline') return 'You appear to be offline';
    if (res.reason === 'data_consent_not_granted') return 'Sync consent not granted';
    return 'Sync not connected';
  }

  function beginSyncUiTracking() {
    if (syncUiPendingCount === 0) {
      const lastSyncedEl = document.getElementById('sync-last-synced');
      pendingSyncLastSyncedText = lastSyncedEl ? lastSyncedEl.textContent : '';
    }
    syncUiPendingCount += 1;
  }

  function endSyncUiTracking() {
    if (syncUiPendingCount > 0) {
      syncUiPendingCount -= 1;
    }
    if (syncUiPendingCount === 0) {
      pendingSyncLastSyncedText = '';
    }
  }

  function buildLastSyncedText(meta, fallbackText) {
    return meta.lastSync
      ? `Last synced: ${formatTimeAgo(meta.lastSync)}`
      : fallbackText;
  }

  function getVisibleLastSyncedText(meta, fallbackText) {
    if (syncUiPendingCount > 0) {
      return pendingSyncLastSyncedText || fallbackText || 'Syncing...';
    }
    return buildLastSyncedText(meta, fallbackText);
  }

  async function runTrackedSyncMessage(type, payload = {}) {
    beginSyncUiTracking();
    try {
      return await requestSyncMessage(type, payload);
    } finally {
      endSyncUiTracking();
    }
  }

  async function sendRuntimeMessage(message, options = {}) {
    return AFFOMessaging.sendRuntimeMessage(browser, message, Object.assign({
      directFirst: true,
      directHandlerName: 'affoHandleRuntimeMessage',
      retryMs: 3000,
      retryDelayMs: 100,
      noReceiverMessage: MESSAGING_UNAVAILABLE_MESSAGE
    }, options));
  }

  async function requestSyncMessage(type, payload = {}) {
    // Firefox can transiently lose the background message receiver right after OAuth tab flows.
    const res = await sendRuntimeMessage(Object.assign({ type }, payload), { retryMs: 3000, retryDelayMs: 100 });
    if (!res) throw new Error('No response from background');
    if (!res.ok && !res.skipped) {
      throw new Error(res.error || 'Sync failed');
    }
    return res;
  }

  async function presentSyncFailureModal(message, fallbackAction) {
    const reconnectStatus = await getGDriveReconnectStatus();
    if (reconnectStatus) {
      showSyncFailureModal(reconnectStatus.message || message, {
        action: connectGDrive,
        primaryLabel: 'Reconnect Google Drive',
        dismissLabel: 'Dismiss'
      });
      return;
    }

    showSyncFailureModal(message, {
      action: fallbackAction,
      primaryLabel: 'Retry',
      dismissLabel: 'Dismiss'
    });
  }

  // Theme functionality to match essential-buttons-toolbar
  function overrideTheme(theme) {
    document.documentElement.classList.toggle('dark-theme', theme === 'dark');
    document.documentElement.classList.toggle('light-theme', theme === 'light');
  }

  // Use auto theme to match essential-buttons-toolbar default behavior
  overrideTheme('auto');

  // Update preview after saving toolbar settings (simple, non-live version)
  function updatePreviewAfterSave() {
    const preview = document.getElementById('left-toolbar-preview');
    if (!preview) return;

    // Always keep preview hidden since we have the real toolbar injected directly
    preview.style.display = 'none';
  }

  // Icon theme switching functionality (like Essential)
  function showSVG(svgs, theme, additionalClass) {
    svgs.forEach((svg) => {
      if (
        svg.classList.contains(theme) &&
        (!additionalClass || svg.classList.contains(additionalClass))
      ) {
        svg.style.display = 'block';
      } else {
        svg.style.display = 'none';
      }
    });
  }

  function applyIconThemeToPreview() {
    try {
      const iconTheme = document.getElementById('icon-theme').value || 'heroIcons';
      const allSVGs = document.querySelectorAll('#left-toolbar-preview svg');
      showSVG(allSVGs, iconTheme);
    } catch (e) {
      console.error('[AFFO Options] Error applying icon theme to preview:', e);
    }
  }

  // Add click behaviors for preview buttons (like Essential)
  function addPreviewClickBehaviors() {
    const previewButtons = document.querySelectorAll('.preview-button');

    previewButtons.forEach((button, index) => {
      // Close Tab button is the 3rd button (index 2)
      if (index === 2) {
        button.style.cursor = 'pointer';
        button.title = 'Close options page';
        button.addEventListener('click', function() {
          // Essential-style behavior: show button info instead of closing
          alert('Close Tab Button\n\nThis button closes the current tab when used in the actual toolbar.\n\n(Preview only - not functional)');
        });
      } else {
        // Make other buttons show they're not clickable
        button.style.cursor = 'default';
        button.title = 'Preview only - not functional';
      }
    });
  }

  const DEFAULT_SERIF = ['PT Serif', 'mencken-std'];
  const DEFAULT_SANS = ['Apercu Pro'];
  const DEFAULT_PRESERVED = ['Font Awesome 5 Free', 'Font Awesome 5 Brands', 'Font Awesome 6 Free', 'Font Awesome 6 Brands', 'FontAwesome', 'Material Icons', 'Material Icons Outlined', 'Material Icons Round', 'Material Icons Sharp', 'Material Symbols Outlined', 'Material Symbols Rounded', 'Material Symbols Sharp', 'bootstrap-icons', 'remixicon', 'icomoon'];
  const DEFAULT_FFONLY = ['x.com'];
  const DEFAULT_INLINE = ['x.com'];
  const DEFAULT_AGGRESSIVE = ['www.thedeepview.com'];
  const DEFAULT_WAITFORIT = [];
  const DEFAULT_APPLY_AFTER_PARSING = [];
  const DEFAULT_IGNORE_COMMENTS = [];
  const DEFAULT_BLOCK_JAVASCRIPT = AFFOBlockJavascriptUtils.DEFAULT_DOMAINS.slice();
  const DEFAULT_SUBSTACK_ROULETTE_BEIGE_DISABLED = [];
  const DEFAULT_TOOLBAR_WIDTH = 36;
  const DEFAULT_TOOLBAR_HEIGHT = 50;
  const SYNC_OPTIONAL_DATA_COLLECTION = ['browsingActivity', 'authenticationInfo', 'technicalAndInteraction'];
  const SYNC_LEGACY_DATA_CONSENT_KEY = 'affoLegacySyncDataConsent';
  const IMPORT_EXPORT_LONG_PRESS_MS = 650;

  async function hasLegacySyncDataConsent() {
    try {
      const data = await browser.storage.local.get(SYNC_LEGACY_DATA_CONSENT_KEY);
      return data[SYNC_LEGACY_DATA_CONSENT_KEY] === true;
    } catch (_) {
      return false;
    }
  }

  async function ensureLegacySyncDataConsent() {
    const alreadyGranted = await hasLegacySyncDataConsent();
    if (alreadyGranted) return true;

    const promptText = 'Cloud sync sends extension settings and sync credentials/configuration to your selected provider (Google Drive or WebDAV). Allow sync data sharing?';
    const granted = window.confirm(promptText);
    if (!granted) {
      throw new Error('Sync consent was not granted');
    }
    await browser.storage.local.set({ [SYNC_LEGACY_DATA_CONSENT_KEY]: true });
    return true;
  }

  async function requestBuiltInSyncDataCollectionConsent() {
    if (!browser.permissions || typeof browser.permissions.request !== 'function') {
      return { supported: false, granted: false };
    }

    try {
      // Must be called directly from a user input handler.
      const granted = await browser.permissions.request({
        data_collection: SYNC_OPTIONAL_DATA_COLLECTION
      });
      return { supported: true, granted: !!granted };
    } catch (e) {
      const message = e && e.message ? e.message : String(e);

      if (/data_collection|unexpected property|invalid permission/i.test(message)) {
        return { supported: false, granted: false };
      }

      if (/user input handler/i.test(message)) {
        let alreadyGranted = false;
        if (browser.permissions && typeof browser.permissions.contains === 'function') {
          try {
            alreadyGranted = await browser.permissions.contains({
              data_collection: SYNC_OPTIONAL_DATA_COLLECTION
            });
          } catch (_) {}
        }
        if (alreadyGranted) return { supported: true, granted: true };
      }

      throw e;
    }
  }

  async function ensureSyncDataCollectionConsent() {
    // Request built-in consent first while still in direct click flow.
    const builtIn = await requestBuiltInSyncDataCollectionConsent();
    if (builtIn.supported) {
      if (!builtIn.granted) {
        throw new Error('Sync consent was not granted');
      }
      return true;
    }

    // Older Firefox fallback path.
    const legacyGranted = await ensureLegacySyncDataConsent();
    if (!legacyGranted) {
      throw new Error('Sync consent was not granted');
    }
    return true;
  }

  // Tab functionality
  function initTabs() {
    const tabs = [
      { tab: document.getElementById('toolbarTab'), section: document.getElementById('toolbarSettings') },
      { tab: document.getElementById('customTab'), section: document.getElementById('customSettings') },
      { tab: document.getElementById('advancedTab'), section: document.getElementById('advancedSettings') },
    ];

    // Set initial active state - General tab is active by default
    tabs[0].tab.classList.add('active');

    const faceoffCircle = document.querySelector('#settingsTabs .faceoff-circle');
    const isChromiumOptions = document.documentElement.classList.contains('affo-chromium-options');

    tabs.forEach(({ tab, section }) => {
      tab.addEventListener('click', () => {
        tabs.forEach(t => {
          t.section.style.display = 'none';
          t.tab.classList.remove('active');
          t.tab.style.borderColor = 'var(--box-background)';
        });
        section.style.display = 'block';
        tab.classList.add('active');
        tab.style.borderColor = 'var(--primary-color)';

        // Darken faceoff circle when custom tab (center) is active
        if (faceoffCircle) {
          faceoffCircle.style.background = tab.id === 'customTab'
            ? (isChromiumOptions ? 'rgba(0, 51, 160, 0.12)' : 'rgba(0, 51, 160, 0.2)')
            : (isChromiumOptions ? 'transparent' : '#ffffff');
        }

        // Load custom/local font settings when switching to that tab
        if (tab.id === 'customTab') { loadCustomCss(); loadCustomAxes(); }
      });
    });
  }

  // Custom CSS editor
  let customCssLoaded = false;
  let localFontsLoaded = false;

  function normalizeLocalFontsInput(text) {
    if (globalThis.AFFOLocalFontUtils && typeof AFFOLocalFontUtils.normalizeLocalFonts === 'function') {
      return AFFOLocalFontUtils.normalizeLocalFonts(text);
    }
    return fromTextarea(text);
  }

  // Scans are user-initiated. Only metadata for saved families leaves
  // this page, and it stays in device-local storage.
  let localMetadata = {};
  const stagedAxisFiles = new Map();
  const scannedFonts = new Map();

  async function scanFonts(getFonts) {
    const status = document.getElementById('local-scan-status');
    const results = document.getElementById('local-scan-results');
    const list = document.getElementById('local-scan-list');
    const buttons = ['scan-installed-fonts', 'scan-font-folder'].map(id => document.getElementById(id));
    buttons.forEach(button => { button.disabled = true; });
    results.hidden = true;
    list.replaceChildren();
    scannedFonts.clear();
    status.textContent = 'Reading font metadata…';
    try {
      const fonts = await getFonts();
      let skipped = 0;
      for (const [index, font] of fonts.entries()) {
        if (index % 10 === 0) status.textContent = `Checking ${index + 1} of ${fonts.length}…`;
        try {
          const file = font.blob ? await font.blob() : font;
          const faces = await AFFOPageFontUtils.readLocalFaces(await file.arrayBuffer());
          for (const face of faces) {
            const family = faces.length > 1 ? face.family : font.family || face.family;
            if (!family || !face.axes.length) continue;
            if (face.instances && faces.length === 1 && /italic/i.test(font.style || '')) {
              face.instances.forEach(item => { item.fontStyle = 'italic'; });
            }
            const previous = scannedFonts.get(family);
            scannedFonts.set(family, AFFOPageFontUtils.combineFaces(previous ? [previous, face] : [face]));
          }
        } catch (_) { skipped++; }
      }
      for (const name of [...scannedFonts.keys()].sort()) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = name;
        label.append(input, name + ' · ' + scannedFonts.get(name).axes.join(', '));
        list.append(label);
      }
      results.hidden = !scannedFonts.size;
      status.textContent = `Found ${scannedFonts.size} variable families.` + (skipped ? ` Could not read ${skipped} files.` : '');
    } catch (error) {
      status.textContent = 'Font scan failed. ' + error.message;
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  function setupFontScan() {
    const installed = document.getElementById('scan-installed-fonts');
    installed.hidden = typeof window.queryLocalFonts !== 'function';
    installed.addEventListener('click', () => scanFonts(() => window.queryLocalFonts()));
    const folder = document.getElementById('local-folder');
    document.getElementById('scan-font-folder').addEventListener('click', () => folder.click());
    folder.addEventListener('change', () => {
      const fonts = Array.from(folder.files).filter(file => /\.(ttf|otf|ttc|otc|woff2?)$/i.test(file.name));
      folder.value = '';
      scanFonts(() => fonts);
    });
    document.getElementById('select-all-variable').addEventListener('click', () => {
      document.querySelectorAll('#local-scan-list input').forEach(input => { input.checked = true; });
    });
    document.getElementById('add-local-selection').addEventListener('click', () => {
      const editor = document.getElementById('local-fonts-editor');
      const names = normalizeLocalFontsInput(editor.value);
      for (const input of document.querySelectorAll('#local-scan-list input:checked')) {
        names.push(input.value);
        localMetadata[input.value] = scannedFonts.get(input.value);
      }
      editor.value = toTextarea(normalizeLocalFontsInput(names));
      document.getElementById('local-scan-status').textContent = 'Review the family list and save to apply.';
    });
  }

  function updateLocalAxisFamilies(fonts) {
    const select = document.getElementById('local-axis-family');
    select.replaceChildren(...fonts.map(name => new window.Option(name, name)));
    document.getElementById('local-axis-tools').hidden = !fonts.length;
  }

  async function readLocalAxes(event) {
    const file = event.target.files[0];
    const family = document.getElementById('local-axis-family').value;
    if (!file || !family) return;
    const status = document.getElementById('axes-status');
    try {
      const metadata = await AFFOPageFontUtils.buildFontBinaryAxisDefinition(await file.arrayBuffer(), { includeFamily: true });
      if (!metadata.axes.length) {
        status.textContent = 'No readable variable axes in this file.';
        return;
      }
      const count = copyDetectedAxes(family, metadata);
      stagedAxisFiles.set(family, AFFOPageFontUtils.combineFaces([metadata]));
      refreshAxisFamilies(family);
      status.textContent = `Read ${metadata.axes.length} axes for ${family}. Added ${count} to the editor. Save to apply.`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      event.target.value = '';
    }
  }

  async function loadLocalFonts() {
    if (localFontsLoaded) return;
    const editor = document.getElementById('local-fonts-editor');
    if (!editor) return;
    const stored = await browser.storage.local.get(['affoLocalFonts', 'affoLocalFontMetadata']);
    localMetadata = stored.affoLocalFontMetadata || {};
    const fonts = normalizeLocalFontsInput(stored.affoLocalFonts || []);
    editor.value = toTextarea(fonts);
    updateLocalAxisFamilies(fonts);
    localFontsLoaded = true;
  }

  async function saveLocalFonts() {
    const editor = document.getElementById('local-fonts-editor');
    const status = document.getElementById('local-fonts-status');
    const fonts = normalizeLocalFontsInput(editor.value);
    const saved = new Set(fonts);
    for (const name of stagedAxisFiles.keys()) if (!saved.has(name)) stagedAxisFiles.delete(name);
    localMetadata = Object.fromEntries(Object.entries(localMetadata).filter(([name]) => saved.has(name)));
    await browser.storage.local.set({ affoLocalFonts: fonts, affoLocalFontMetadata: localMetadata });
    editor.value = toTextarea(fonts);
    updateLocalAxisFamilies(fonts);
    refreshAxisFamilies();
    status.textContent = 'Saved!';
    setTimeout(() => { status.textContent = ''; }, 2000);
  }

  async function loadCustomCss() {
    if (customCssLoaded) return;
    const editor = document.getElementById('custom-css-editor');
    const stored = await browser.storage.local.get('affoCustomFontsCss');
    let cssText = stored.affoCustomFontsCss;
    if (!cssText) {
      try {
        const response = await fetch(browser.runtime.getURL('custom-fonts-starter.css'));
        cssText = await response.text();
      } catch (_e) {
        cssText = '';
      }
    }
    editor.value = cssText;
    customCssLoaded = true;
  }

  function readFileAsText(file) {
    if (file && typeof file.text === 'function') {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(reader.result == null ? '' : String(reader.result));
      };
      reader.onerror = () => {
        reject(reader.error || new Error('Failed to read file'));
      };
      reader.readAsText(file);
    });
  }

  function downloadTextFile(filename, text, contentType) {
    const blob = new Blob([text], { type: `${contentType};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function isAndroidRuntime() {
    return /\bAndroid\b/i.test(navigator.userAgent || '');
  }

  async function shareTextFile(filename, text, contentType) {
    if (typeof navigator.share !== 'function' || typeof window.File !== 'function') {
      return 'unavailable';
    }

    const file = new window.File([text], filename, { type: contentType });
    const shareData = {
      title: filename,
      files: [file]
    };

    if (typeof navigator.canShare === 'function' && !navigator.canShare(shareData)) {
      return 'unavailable';
    }

    try {
      await navigator.share(shareData);
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'canceled';
      throw e;
    }
  }

  async function exportTextFile(filename, text, contentType) {
    const shareResult = await shareTextFile(filename, text, contentType);
    if (shareResult !== 'unavailable') return shareResult;
    if (isAndroidRuntime()) return 'unsupported';
    downloadTextFile(filename, text, contentType);
    return 'downloaded';
  }

  function setupImportExportButton(buttonId, importAction, exportAction) {
    const button = document.getElementById(buttonId);
    if (!button) return;

    let longPressTimer = null;
    let suppressClick = false;

    function clearPressState() {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      button.classList.remove('long-press-ready');
    }

    button.addEventListener('pointerdown', (e) => {
      if (button.disabled) return;
      if (e.button != null && e.button !== 0) return;
      clearPressState();
      suppressClick = false;
      if (typeof button.setPointerCapture === 'function' && e.pointerId != null) {
        try {
          button.setPointerCapture(e.pointerId);
        } catch (_e) {
          // Best-effort; older browsers may reject pointer capture.
        }
      }
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        suppressClick = true;
        button.classList.add('long-press-ready');
        exportAction();
        setTimeout(() => {
          button.classList.remove('long-press-ready');
        }, 250);
      }, IMPORT_EXPORT_LONG_PRESS_MS);
    });

    button.addEventListener('pointerup', () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      clearPressState();
    });

    button.addEventListener('pointercancel', clearPressState);
    button.addEventListener('pointerleave', () => {
      clearPressState();
    });
    button.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
    button.addEventListener('click', (e) => {
      if (suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressClick = false;
        return;
      }
      importAction();
    });
  }

  function setupLongPressTooltips(selector) {
    const buttons = Array.from(document.querySelectorAll(selector));
    const LONG_PRESS_MS = 420;
    buttons.forEach((button) => {
      let longPressTimer = null;
      let hideTimer = null;
      let suppressClick = false;
      let activePointerId = null;

      function clearTimer() {
        if (longPressTimer) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
      }

      function clearHideTimer() {
        if (hideTimer) {
          clearTimeout(hideTimer);
          hideTimer = null;
        }
      }

      function showTooltipFromLongPress() {
        longPressTimer = null;
        suppressClick = true;
        button.classList.add('tooltip-visible');
      }

      function startPressTimer() {
        if (button.disabled) return;
        clearTimer();
        clearHideTimer();
        suppressClick = false;
        longPressTimer = setTimeout(showTooltipFromLongPress, LONG_PRESS_MS);
      }

      function scheduleHideTooltip() {
        clearTimer();
        activePointerId = null;
        clearHideTimer();
        hideTimer = setTimeout(() => {
          hideTimer = null;
          button.classList.remove('tooltip-visible');
        }, 900);
      }

      function hideTooltip() {
        clearTimer();
        clearHideTimer();
        activePointerId = null;
        button.classList.remove('tooltip-visible');
      }

      button.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'touch') return;
        activePointerId = e.pointerId;
        startPressTimer();
      });

      button.addEventListener('pointerup', (e) => {
        if (activePointerId != null && e.pointerId !== activePointerId) return;
        scheduleHideTooltip();
      });
      button.addEventListener('pointercancel', (e) => {
        if (e.pointerType === 'touch') return;
        hideTooltip();
      });
      button.addEventListener('pointerleave', hideTooltip);
      button.addEventListener('touchstart', () => {
        startPressTimer();
      }, { passive: true });
      button.addEventListener('touchend', () => {
        scheduleHideTooltip();
      });
      button.addEventListener('touchcancel', () => {
        hideTooltip();
      });
      button.addEventListener('mousedown', () => {
        if (window.PointerEvent) return;
        startPressTimer();
      });
      button.addEventListener('mouseup', () => {
        if (window.PointerEvent) return;
        clearTimer();
        setTimeout(() => {
          button.classList.remove('tooltip-visible');
        }, 900);
      });
      button.addEventListener('mouseleave', () => {
        if (window.PointerEvent) return;
        hideTooltip();
      });
      button.addEventListener('blur', hideTooltip);
      button.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      });
      button.addEventListener('click', (e) => {
        if (!suppressClick) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        suppressClick = false;
      }, true);
    });
  }

  async function saveCustomCss() {
    const editor = document.getElementById('custom-css-editor');
    const status = document.getElementById('css-status');
    const cssText = editor.value;
    await browser.storage.local.set({ affoCustomFontsCss: cssText });
    refreshAxisFamilies();
    status.textContent = 'Saved!';
    setTimeout(() => { status.textContent = ''; }, 2000);
  }

  async function resetCustomCss() {
    if (!confirm('Reset custom CSS to the default starter content?')) return;
    const editor = document.getElementById('custom-css-editor');
    const status = document.getElementById('css-status');
    try {
      const response = await fetch(browser.runtime.getURL('custom-fonts-starter.css'));
      const cssText = await response.text();
      editor.value = cssText;
      await browser.storage.local.set({ affoCustomFontsCss: cssText });
      refreshAxisFamilies();
      status.textContent = 'Reset to default!';
      setTimeout(() => { status.textContent = ''; }, 2000);
    } catch (e) {
      status.textContent = 'Failed to load default CSS.';
    }
  }

  async function importCustomCssFile() {
    const input = document.getElementById('custom-css-file-input');
    const editor = document.getElementById('custom-css-editor');
    const status = document.getElementById('css-status');
    const file = input && input.files && input.files[0];
    if (!file) return;

    try {
      const cssText = await readFileAsText(file);
      editor.value = cssText;
      await browser.storage.local.set({ affoCustomFontsCss: cssText });
      refreshAxisFamilies();
      customCssLoaded = true;
      status.textContent = `Imported ${file.name}`;
      setTimeout(() => { status.textContent = ''; }, 2500);
    } catch (e) {
      status.textContent = 'Import failed: ' + (e.message || e);
      setTimeout(() => { status.textContent = ''; }, 4000);
    } finally {
      input.value = '';
    }
  }

  async function exportCustomCssFile() {
    const editor = document.getElementById('custom-css-editor');
    const status = document.getElementById('css-status');
    try {
      await loadCustomCss();
      const cssText = editor.value || '';
      const result = await exportTextFile('custom-fonts.css', cssText, 'text/css');
      if (result === 'unsupported') {
        status.textContent = 'Export not supported here.';
      } else if (result === 'canceled') {
        status.textContent = 'Export canceled.';
      } else {
        status.textContent = result === 'shared' ? 'Shared custom-fonts.css' : 'Exported custom-fonts.css';
      }
      setTimeout(() => { status.textContent = ''; }, 2500);
    } catch (e) {
      status.textContent = 'Export failed: ' + (e.message || e);
      setTimeout(() => { status.textContent = ''; }, 4000);
    }
  }

  function showScanFailures(failures) {
    const container = document.getElementById('axis-scan-failures');
    container.replaceChildren();
    if (!failures.length) return;
    let list = container;
    if (failures.length > 1) {
      list = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Show ' + failures.length + ' failures';
      list.append(summary);
      container.append(list);
    }
    for (const { fontName, face, reason, url, embedded } of failures) {
      const row = document.createElement('div');
      row.className = 'scan-failure';
      const family = document.createElement('strong');
      family.textContent = fontName;
      const cause = document.createElement('span');
      cause.textContent = reason;
      row.append('⚠ ', family, ' · ' + face + ' · ', cause);
      if (url) {
        const source = new URL(url);
        const details = document.createElement('details');
        const filename = document.createElement('summary');
        filename.textContent = source.pathname.split('/').pop() || source.host;
        filename.title = 'Show full URL';
        const address = document.createElement('code');
        address.textContent = url;
        details.append(filename, address);
        row.append(details);
      } else if (embedded) {
        row.append(' · Embedded font');
      }
      list.append(row);
    }
  }

  function setupCustomAxisScan() {
    const start = document.getElementById('scan-custom-axes');
    const stop = document.getElementById('stop-custom-axes');
    const status = document.getElementById('axis-scan-status');
    const progress = document.getElementById('axis-scan-progress');
    const count = n => n + (n === 1 ? ' family' : ' families');
    let job;

    stop.addEventListener('click', () => {
      stop.disabled = true;
      status.textContent = 'Stopping and saving completed families…';
      job?.cancel();
    });

    start.addEventListener('click', async () => {
      if (start.disabled) return;
      start.disabled = start.hidden = true;
      stop.disabled = stop.hidden = false;
      stop.focus({ preventScroll: true });
      progress.removeAttribute('value');
      progress.hidden = false;
      const failures = [];
      showScanFailures(failures);
      status.textContent = 'Checking saved results…';
      let finished = 0;
      let incomplete = 0;
      try {
        const catalog = await browser.runtime.sendMessage({ type: 'affoCatalog' });
        const pending = catalog.filter(entry => !entry.tags);
        const skipped = catalog.length - pending.length;
        const total = pending.reduce((sum, entry) => sum + entry.files, 0);
        progress.max = Math.max(1, total);
        progress.value = 0;
        if (!pending.length) {
          status.textContent = 'Already checked · ' + count(skipped) + ' verified';
          return;
        }
        if (stop.disabled) {
          status.textContent = 'Stopped before scanning.';
          return;
        }
        let file = 0;
        let previousFiles = 0;
        const report = () => {
          if (stop.disabled || finished === pending.length) return;
          const left = total - progress.value;
          status.textContent = pending[finished].name + ' · ' + count(pending.length - finished) +
            ' · ' + left + (left === 1 ? ' file left' : ' files left');
        };
        report();
        job = AFFOMessaging.inspectFont({
          type: 'affoScanCustomFonts', names: pending.map(entry => entry.name)
        }, event => {
          const entry = pending[finished];
          if (event.file) {
            file++;
          } else {
            if (event.incomplete) {
              incomplete++;
              for (const failure of event.failures) failures.push({ fontName: event.fontName, ...failure });
            }
            finished++;
            previousFiles += entry.files;
            file = 0;
          }
          progress.value = previousFiles + file;
          report();
        });
        const result = await job.promise;
        const summary = [result.stopped ? 'Stopped' : 'Scan complete', finished - incomplete + ' verified'];
        if (incomplete) summary.push(incomplete + ' incomplete');
        if (skipped) summary.push(skipped + ' skipped');
        if (finished < pending.length) summary.push(count(pending.length - finished) + ' remaining');
        status.textContent = summary.join(' · ');
      } catch (error) {
        status.textContent = 'Scan failed. ' + error.message;
      } finally {
        showScanFailures(failures);
        job = null;
        const returnFocus = document.activeElement === stop || document.activeElement === document.body;
        progress.hidden = stop.hidden = true;
        start.disabled = start.hidden = false;
        if (returnFocus) start.focus({ preventScroll: true });
        await refreshAxisFamilies();
      }
    });
  }

  // The inspector reads the catalog, never font rules or files. Keep the
  // draft separate from discovery, including across refreshes and tab changes.
  const axisEditor = document.getElementById('custom-axes-editor');
  const axisFamily = document.getElementById('axis-family');
  const copyAxes = document.getElementById('copy-axes');
  const axisSource = document.getElementById('axis-source');
  const axisTable = document.getElementById('axis-comparison');
  const instances = document.getElementById('axis-instances');
  const axisWarnings = document.getElementById('axis-warnings');
  let axisFamilies = new Map();
  let axisRequest = 0;
  let catalogRequest = 0;

  function fillEditor(data) {
    axisEditor.value = Object.keys(data).length ? JSON.stringify(data, null, 2) : '';
  }

  async function loadCustomAxes() {
    await loadLocalFonts();
    if (axisEditor.disabled) {
      const stored = await browser.storage.local.get('affoCustomFontAxes');
      fillEditor(stored.affoCustomFontAxes || {});
      axisEditor.disabled = false;
      for (const id of ['save-axes', 'reset-axes', 'import-axes', 'read-local-axes']) {
        document.getElementById(id).disabled = false;
      }
      await refreshAxisFamilies(Object.keys(stored.affoCustomFontAxes || {})[0]);
      return;
    }
    await refreshAxisFamilies();
  }

  async function refreshAxisFamilies(preferred = axisFamily.value) {
    const request = ++catalogRequest;
    copyAxes.disabled = true;
    try {
      const catalog = await browser.runtime.sendMessage({ type: 'affoCatalog' });
      if (request !== catalogRequest) return;
      axisFamilies = new Map(catalog.map(entry => [entry.name, entry]));
      // A web rule takes precedence over a local family of the same name.
      for (const option of document.getElementById('local-axis-family').options) {
        const name = option.value;
        const metadata = stagedAxisFiles.get(name) || localMetadata[name];
        if (!axisFamilies.has(name)) axisFamilies.set(name, { name, local: true, metadata, tags: metadata?.axes });
      }
      const sorted = [...axisFamilies.values()].sort((a, b) => a.name.localeCompare(b.name));
      axisFamily.replaceChildren(...sorted.map(({ name, local, tags }) =>
        new window.Option(name + (local ? ' · Local' : ' · Web') + (tags?.length ? ' · ' + tags.join(', ') : ''), name)));
      axisFamily.value = axisFamilies.has(preferred) ? preferred :
        sorted.find(entry => entry.tags?.length)?.name || sorted[0]?.name || '';
      await compareAxes();
    } catch (error) {
      if (request === catalogRequest) axisSource.textContent = 'Could not load saved axes. ' + error.message;
    }
  }

  function drawAxes(entry, overrides) {
    const metadata = entry?.metadata;
    const detected = metadata ? AFFOAxisOverrides.detectedAxes(metadata) : [];
    const tags = new Set([...detected, ...overrides].map(axis => axis.tag));
    const format = axis => axis ? `${axis.min}–${axis.max} (default ${axis.defaultValue})` : '—';
    const body = axisTable.tBodies[0];
    body.replaceChildren();
    for (const tag of tags) {
      const row = body.insertRow();
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = tag;
      row.append(heading);
      row.insertCell().textContent = format(detected.find(axis => axis.tag === tag));
      row.insertCell().textContent = format(overrides.find(axis => axis.tag === tag));
    }
    axisTable.hidden = !tags.size;
    const presets = metadata?.instances || [];
    instances.hidden = !presets.length;
    instances.querySelector('summary').textContent = 'Named instances (' + presets.length + ')';
    instances.querySelector('ul').replaceChildren(...presets.map(preset => {
      const item = document.createElement('li');
      const values = Object.entries(preset.coordinates).map(([tag, value]) => tag + ' ' + value);
      item.textContent = preset.name + (preset.fontStyle === 'italic' ? ' (italic)' : '') + ' · ' + values.join(', ');
      return item;
    }));
    copyAxes.disabled = !detected.some(axis => !overrides.some(item => item.tag === axis.tag));
    if (!entry) axisSource.textContent = 'Add a custom or local font to inspect its axes.';
    else if (!metadata) axisSource.textContent = entry.local
      ? 'No saved detection. Read the local font file to see its axes.'
      : 'No saved detection. Scan custom font axes above or select the font in the picker.';
    else if (!detected.length) axisSource.textContent = 'No variable axes detected.';
    else axisSource.textContent = entry.bundled ? 'Bundled font metadata' : 'Detected ranges and defaults';
  }

  async function compareAxes() {
    const request = ++axisRequest;
    const selected = axisFamily.value;
    const entry = axisFamilies.get(selected);
    let draft;
    try {
      draft = AFFOAxisOverrides.parse(axisEditor.value);
      axisEditor.removeAttribute('aria-invalid');
    } catch (error) {
      axisEditor.setAttribute('aria-invalid', 'true');
      axisWarnings.textContent = error.message;
      drawAxes(entry, []);
      copyAxes.disabled = true;
      return;
    }
    const messages = [];
    axisWarnings.replaceChildren();
    copyAxes.disabled = true;
    axisTable.hidden = instances.hidden = true;
    axisSource.textContent = 'Reading saved axes…';
    // Check every edited family, including those outside the selected row.
    for (const name of new Set([selected, ...Object.keys(draft)])) {
      const family = axisFamilies.get(name);
      if (family?.tags && !family.local && !family.metadata) {
        try {
          const result = await browser.runtime.sendMessage({ type: 'affoCatalogFamily', fontName: name, metadataOnly: true });
          if (request !== axisRequest) return;
          family.metadata = result?.metadata;
        } catch (_) {
          if (request !== axisRequest) return;
          messages.push('Could not read saved axes for ' + name + '.');
        }
      }
      const list = Object.hasOwn(draft, name) ? draft[name] : [];
      if (name === selected) drawAxes(entry, list);
      if (list.length && !family) messages.push(name + ' is not a saved custom or local family.');
      else messages.push(...AFFOAxisOverrides.warnings(name, list, family?.metadata));
    }
    for (const message of messages) {
      const line = document.createElement('div');
      line.textContent = message;
      axisWarnings.append(line);
    }
  }

  function copyDetectedAxes(family, metadata) {
    const draft = AFFOAxisOverrides.parse(axisEditor.value);
    const current = Object.hasOwn(draft, family) ? draft[family] : [];
    const missing = AFFOAxisOverrides.detectedAxes(metadata).filter(axis => !current.some(item => item.tag === axis.tag));
    fillEditor({ ...draft, [family]: [...current, ...missing] });
    return missing.length;
  }

  async function saveCustomAxes() {
    const status = document.getElementById('axes-status');
    try {
      const data = AFFOAxisOverrides.parse(axisEditor.value);
      const updates = { affoCustomFontAxes: data };
      const staged = new Map(stagedAxisFiles);
      if (staged.size) {
        const stored = await browser.storage.local.get('affoLocalFontMetadata');
        updates.affoLocalFontMetadata = { ...stored.affoLocalFontMetadata, ...Object.fromEntries(staged) };
      }
      await browser.storage.local.set(updates);
      for (const [family, metadata] of staged) {
        localMetadata[family] = metadata;
        if (stagedAxisFiles.get(family) === metadata) stagedAxisFiles.delete(family);
      }
      fillEditor(data);
      compareAxes();
      status.textContent = 'Saved!';
      setTimeout(() => { status.textContent = ''; }, 2000);
    } catch (e) {
      status.textContent = 'Error: ' + (e.message || e);
    }
  }

  async function resetCustomAxes() {
    if (!confirm('Clear all manual axis overrides? Detected axes will be kept.')) return;
    const status = document.getElementById('axes-status');
    try {
      await browser.storage.local.set({ affoCustomFontAxes: {} });
      fillEditor({});
      compareAxes();
      status.textContent = 'Overrides cleared.';
    } catch (e) {
      status.textContent = 'Could not clear overrides. ' + e.message;
    }
  }

  async function importCustomAxesFile() {
    const input = document.getElementById('custom-axes-file-input');
    const status = document.getElementById('axes-status');
    const file = input && input.files && input.files[0];
    if (!file) return;

    try {
      const axesText = await readFileAsText(file);
      const data = AFFOAxisOverrides.parse(axesText);
      await browser.storage.local.set({ affoCustomFontAxes: data });
      fillEditor(data);
      compareAxes();
      status.textContent = `Imported ${file.name}`;
      setTimeout(() => { status.textContent = ''; }, 2500);
    } catch (e) {
      status.textContent = 'Import failed: ' + (e.message || e);
      setTimeout(() => { status.textContent = ''; }, 4000);
    } finally {
      input.value = '';
    }
  }

  async function exportCustomAxesFile() {
    const status = document.getElementById('axes-status');
    try {
      const data = AFFOAxisOverrides.parse(axisEditor.value);
      const axesText = JSON.stringify(data, null, 2) + '\n';
      fillEditor(data);
      const exportResult = await exportTextFile('custom-font-axes.json', axesText, 'application/json');
      if (exportResult === 'unsupported') {
        status.textContent = 'Export not supported here.';
      } else if (exportResult === 'canceled') {
        status.textContent = 'Export canceled.';
      } else {
        status.textContent = exportResult === 'shared' ? 'Shared custom-font-axes.json' : 'Exported custom-font-axes.json';
      }
      setTimeout(() => { status.textContent = ''; }, 2500);
    } catch (e) {
      status.textContent = 'Export failed: ' + (e.message || e);
      setTimeout(() => { status.textContent = ''; }, 4000);
    }
  }

  function normalize(lines){
    return (lines || [])
      .map(s => String(s || '').trim())
      .filter(s => s.length > 0);
  }

  function toTextarea(list){
    return (list || []).join('\n');
  }

  function fromTextarea(text){
    return normalize(String(text || '').split(/\r?\n/));
  }

  // ─── Substack Roulette ────────────────────────────────────────────────

  function renderSubstackRouletteTable(favorites, order, checkedSerif, checkedSans) {
    const tbody = document.getElementById('substack-roulette-tbody');
    const emptyMsg = document.getElementById('substack-roulette-empty');
    if (!tbody) return;

    tbody.innerHTML = '';
    const validNames = new Set(Object.keys(favorites));
    const displayOrder = order.length > 0
      ? order.filter(name => validNames.has(name))
      : Object.keys(favorites);

    if (displayOrder.length === 0) {
      if (emptyMsg) emptyMsg.style.display = 'block';
      return;
    }
    if (emptyMsg) emptyMsg.style.display = 'none';

    displayOrder.forEach(name => {
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      tdName.textContent = name;
      tdName.style.padding = '4px 8px';
      tdName.style.borderBottom = '1px solid var(--box-background)';
      const config = favorites[name];
      if (config && config.fontName) tdName.title = config.fontName;
      tr.appendChild(tdName);

      const tdSerif = document.createElement('td');
      tdSerif.style.textAlign = 'center';
      tdSerif.style.padding = '4px 8px';
      tdSerif.style.borderBottom = '1px solid var(--box-background)';
      const cbSerif = document.createElement('input');
      cbSerif.type = 'checkbox';
      cbSerif.checked = checkedSerif.indexOf(name) !== -1;
      cbSerif.dataset.favName = name;
      cbSerif.dataset.fontType = 'serif';
      tdSerif.appendChild(cbSerif);
      tr.appendChild(tdSerif);

      const tdSans = document.createElement('td');
      tdSans.style.textAlign = 'center';
      tdSans.style.padding = '4px 8px';
      tdSans.style.borderBottom = '1px solid var(--box-background)';
      const cbSans = document.createElement('input');
      cbSans.type = 'checkbox';
      cbSans.checked = checkedSans.indexOf(name) !== -1;
      cbSans.dataset.favName = name;
      cbSans.dataset.fontType = 'sans';
      tdSans.appendChild(cbSans);
      tr.appendChild(tdSans);

      tbody.appendChild(tr);
    });
  }

  async function saveSubstackRoulette() {
    const statusEl = document.getElementById('status-substack-roulette');
    try {
      const enabled = document.getElementById('substack-roulette-enabled').checked;
      const beigeDisabled = fromTextarea(document.getElementById('substack-roulette-beige-disabled-domains').value);
      const serifNames = [];
      const sansNames = [];
      document.querySelectorAll('#substack-roulette-tbody input[type="checkbox"]').forEach(cb => {
        if (!cb.checked) return;
        if (cb.dataset.fontType === 'serif') serifNames.push(cb.dataset.favName);
        if (cb.dataset.fontType === 'sans') sansNames.push(cb.dataset.favName);
      });
      await browser.storage.local.set({
        affoSubstackRoulette: enabled,
        affoSubstackRouletteSerif: serifNames,
        affoSubstackRouletteSans: sansNames,
        affoSubstackRouletteBeigeDisabledDomains: beigeDisabled
      });
      await browser.storage.local.remove('affoSubstackRouletteBrightness');
      statusEl.textContent = 'Saved';
      setTimeout(() => { statusEl.textContent = ''; }, 1500);
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
  }

  async function saveSubstackRouletteLineChange() {
    const statusEl = document.getElementById('status-substack-roulette-line-change');
    try {
      const lines = document.getElementById('substack-roulette-line-change-rules').value.split(/\r?\n/);
      const rules = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        const parts = line.split(/\s*(?:→|->)\s*/);
        if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
          throw new Error(`Invalid rule: ${line}. Use “original font → replacement”.`);
        }
        rules.push({ source: parts[0].trim(), target: parts[1].trim() });
      }
      await browser.storage.local.set({
        affoSubstackRouletteLineChangeEnabled: document.getElementById('substack-roulette-line-change-enabled').checked,
        affoSubstackRouletteLineChangeRules: rules
      });
      statusEl.textContent = 'Saved';
      setTimeout(() => { statusEl.textContent = ''; }, 1500);
    } catch (error) {
      statusEl.textContent = 'Error: ' + (error.message || error);
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
  }

  // ─── Cloud Sync UI ───────────────────────────────────────────────────

  function getSyncFolderPreviewText(suffix) {
    const trimmed = String(suffix || '').trim();
    return trimmed
      ? `Folder: A Font Face-off ${trimmed}`
      : 'Folder: A Font Face-off';
  }

  function updateFolderPreview(inputId, previewId) {
    const input = document.getElementById(inputId);
    const preview = document.getElementById(previewId);
    if (preview) {
      preview.textContent = getSyncFolderPreviewText(input ? input.value : '');
    }
  }

  function updateGDriveFolderPreview() {
    updateFolderPreview('gdrive-folder-suffix', 'gdrive-folder-preview');
  }

  function updateWebDavFolderPreview() {
    updateFolderPreview('webdav-folder-suffix', 'webdav-folder-preview');
  }

  function formatTimeAgo(timestamp) {
    if (!timestamp) return '';
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  async function updateSyncConnectionState() {
    const data = await browser.storage.local.get(['affoSyncBackend', 'affoGDriveTokens', 'affoWebDavConfig', 'affoSyncMeta', GDRIVE_AUTH_STATUS_KEY]);
    const activeBackend = data.affoSyncBackend;
    const selectorEl = document.getElementById('sync-backend-selector');
    const selectEl = document.getElementById('sync-backend-select');
    const connectedLabelEl = document.getElementById('sync-connected-label');
    const lastSyncedEl = document.getElementById('sync-last-synced');
    const authDetailEl = document.getElementById('sync-auth-detail');
    const gdriveAuthActionsEl = document.getElementById('gdrive-auth-actions');
    const gdriveConnectBtn = document.getElementById('gdrive-connect');
    const gdriveDisconnectBtn = document.getElementById('gdrive-disconnect');
    const syncButtons = ['sync-now', 'sync-push', 'sync-pull']
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    const reconnectStatus = activeBackend === 'gdrive' ? data[GDRIVE_AUTH_STATUS_KEY] : null;
    const gdriveReconnectRequired = !!(reconnectStatus && reconnectStatus.state === GDRIVE_RECONNECT_REQUIRED_STATE);

    const tokens = data.affoGDriveTokens;
    const gdriveConnected = !!(tokens && tokens.accessToken && tokens.refreshToken);
    const webdavConfig = data.affoWebDavConfig;
    const webdavConnected = !!(webdavConfig && webdavConfig.serverUrl);
    const connected = (activeBackend === 'gdrive' && gdriveConnected)
      || (activeBackend === 'webdav' && webdavConnected);
    const googleDriveSelected = activeBackend === 'gdrive';
    const errorEl = document.getElementById('sync-last-error');
    const lastError = data.affoSyncMeta?.lastError;
    if (errorEl) {
      errorEl.hidden = !activeBackend || !lastError;
      errorEl.textContent = lastError
        ? `Last sync error (${new Date(lastError.at).toLocaleString()}) — ${lastError.message}`
        : '';
    }

    if (webdavConfig && activeBackend === 'webdav') {
      const serverUrlEl = document.getElementById('webdav-server-url');
      const usernameEl = document.getElementById('webdav-username');
      const passwordEl = document.getElementById('webdav-password');
      const anonymousEl = document.getElementById('webdav-anonymous');
      if (serverUrlEl && document.activeElement !== serverUrlEl) serverUrlEl.value = webdavConfig.serverUrl || '';
      if (usernameEl && document.activeElement !== usernameEl) usernameEl.value = webdavConfig.username || '';
      if (passwordEl && document.activeElement !== passwordEl) passwordEl.value = webdavConfig.password || '';
      if (anonymousEl) {
        anonymousEl.checked = !!webdavConfig.anonymous;
        if (usernameEl) usernameEl.disabled = anonymousEl.checked;
        if (passwordEl) passwordEl.disabled = anonymousEl.checked;
      }
    }

    if (selectEl) {
      selectEl.value = activeBackend || '';
    }
    if (selectorEl) selectorEl.style.display = 'block';
    updateBackendSelector(activeBackend || '');
    if (gdriveAuthActionsEl) {
      gdriveAuthActionsEl.style.display = googleDriveSelected ? 'flex' : 'none';
    }

    if (connected) {
      const backendLabel = activeBackend === 'gdrive' ? 'Google Drive' : 'WebDAV';
      if (connectedLabelEl) connectedLabelEl.textContent = `${backendLabel} ready`;
      if (connectedLabelEl) connectedLabelEl.style.color = 'green';
      syncButtons.forEach((btn) => { btn.disabled = false; });
      if (lastSyncedEl) {
        const meta = data.affoSyncMeta || {};
        lastSyncedEl.textContent = getVisibleLastSyncedText(meta, 'Not yet synced');
      }
      if (authDetailEl) authDetailEl.textContent = '';
    } else if (gdriveReconnectRequired) {
      if (connectedLabelEl) connectedLabelEl.textContent = 'Reconnect Required (Google Drive)';
      if (connectedLabelEl) connectedLabelEl.style.color = '#b35c00';
      syncButtons.forEach((btn) => { btn.disabled = true; });
      if (lastSyncedEl) {
        const meta = data.affoSyncMeta || {};
        lastSyncedEl.textContent = getVisibleLastSyncedText(meta, 'Reconnect Google Drive to resume sync');
      }
      if (authDetailEl) authDetailEl.textContent = buildGDriveReconnectDetail(reconnectStatus);
    } else {
      syncButtons.forEach((btn) => { btn.disabled = true; });
      if (connectedLabelEl) {
        connectedLabelEl.textContent = activeBackend === 'gdrive'
          ? 'Google Drive authorization required'
          : (activeBackend === 'webdav' ? 'WebDAV configuration required' : 'Sync disabled');
      }
      if (connectedLabelEl) connectedLabelEl.style.color = activeBackend ? '#b35c00' : 'green';
      if (authDetailEl) authDetailEl.textContent = '';
      if (lastSyncedEl) lastSyncedEl.textContent = '';
    }

    if (gdriveConnectBtn) {
      gdriveConnectBtn.textContent = 'Authorize';
      gdriveConnectBtn.disabled = !(googleDriveSelected && (!gdriveConnected || gdriveReconnectRequired));
    }
    if (gdriveDisconnectBtn) {
      gdriveDisconnectBtn.textContent = 'Revoke';
      gdriveDisconnectBtn.disabled = !(googleDriveSelected && (gdriveConnected || gdriveReconnectRequired));
    }
  }

  function updateBackendSelector(value) {
    const gdriveConfig = document.getElementById('gdrive-config');
    const webdavConfig = document.getElementById('webdav-config');
    if (gdriveConfig) gdriveConfig.style.display = value === 'gdrive' ? 'block' : 'none';
    if (webdavConfig) webdavConfig.style.display = value === 'webdav' ? 'block' : 'none';
  }

  async function handleSyncBackendSelectionChange(value) {
    const statusEl = document.getElementById('status-sync');
    try {
      if (statusEl) statusEl.textContent = value ? 'Selecting sync source...' : 'Disabling sync...';
      const res = await sendRuntimeMessage({ type: 'affoSyncSetBackend', backend: value }, { retryMs: 3000, retryDelayMs: 100 });
      if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'Sync source update failed');
      if (statusEl) {
        statusEl.textContent = value ? 'Sync source selected' : 'Sync disabled';
        setTimeout(() => { statusEl.textContent = ''; }, 1800);
      }
      await updateSyncConnectionState();
    } catch (e) {
      if (statusEl) {
        statusEl.textContent = 'Error: ' + (e.message || e);
        setTimeout(() => { statusEl.textContent = ''; }, 4000);
      }
      await updateSyncConnectionState();
    }
  }

  async function connectGDrive() {
    const statusEl = document.getElementById('status-gdrive-connect');
    try {
      statusEl.textContent = 'Awaiting consent...';
      await ensureSyncDataCollectionConsent();
      statusEl.textContent = 'Authorizing...';
      const res = await sendRuntimeMessage({ type: 'affoGDriveAuth' }, { retryMs: 3000, retryDelayMs: 100 });
      if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'Connection failed');
      statusEl.textContent = 'Connected. Syncing...';
      await updateSyncConnectionState();
      const syncRes = await runTrackedSyncMessage('affoSyncNow');
      if (syncRes.skipped) {
        statusEl.textContent = `Connected. ${getSyncSkippedMessage(syncRes)}`;
      } else {
        statusEl.textContent = 'Connected and synced';
      }
      setTimeout(() => { statusEl.textContent = ''; }, 2000);
      await updateSyncConnectionState();
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
      await updateSyncConnectionState();
      await presentSyncFailureModal(e.message || String(e), connectGDrive);
    }
  }

  async function connectWebDav() {
    const statusEl = document.getElementById('status-webdav-connect');
    try {
      statusEl.textContent = 'Awaiting consent...';
      await ensureSyncDataCollectionConsent();
      const config = {
        serverUrl: (document.getElementById('webdav-server-url').value || '').trim(),
        username: (document.getElementById('webdav-username').value || '').trim(),
        password: document.getElementById('webdav-password').value || '',
        anonymous: document.getElementById('webdav-anonymous').checked
      };
      if (!config.serverUrl) throw new Error('Server URL is required');
      if (!config.anonymous && (!config.username || !config.password)) {
        throw new Error('Username and password required (or check Anonymous)');
      }
      await saveWebDavFolderSuffix();
      statusEl.textContent = 'Saving...';
      const res = await sendRuntimeMessage({ type: 'affoWebDavConnect', config }, { retryMs: 3000, retryDelayMs: 100 });
      if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'Connection failed');
      statusEl.textContent = 'WebDAV saved';
      setTimeout(() => { statusEl.textContent = ''; }, 2000);
      await updateSyncConnectionState();
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
    }
  }

  async function testWebDav() {
    const statusEl = document.getElementById('status-webdav-connect');
    try {
      statusEl.textContent = 'Awaiting consent...';
      await ensureSyncDataCollectionConsent();
      const config = {
        serverUrl: (document.getElementById('webdav-server-url').value || '').trim(),
        username: (document.getElementById('webdav-username').value || '').trim(),
        password: document.getElementById('webdav-password').value || '',
        anonymous: document.getElementById('webdav-anonymous').checked
      };
      if (!config.serverUrl) throw new Error('Server URL is required');
      await saveWebDavFolderSuffix();
      statusEl.textContent = 'Testing...';
      const res = await sendRuntimeMessage({ type: 'affoWebDavTest', config }, { retryMs: 3000, retryDelayMs: 100 });
      if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'Connection test failed');
      statusEl.textContent = 'Connection OK';
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
    }
  }

  async function disconnectGDrive() {
    const statusEl = document.getElementById('status-gdrive-connect');
    try {
      statusEl.textContent = 'Revoking...';
      const res = await sendRuntimeMessage({ type: 'affoGDriveDisconnect' }, { retryMs: 3000, retryDelayMs: 100 });
      if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'Revoke failed');
      statusEl.textContent = 'Revoked';
      setTimeout(() => { statusEl.textContent = ''; }, 2000);
      await updateSyncConnectionState();
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
    }
  }

  async function syncNow(mode) {
    const syncMode = mode === 'push' || mode === 'pull' ? mode : 'merge';
    const statusEl = document.getElementById('status-sync');
    if (syncMode === 'push' && !confirm('Push this device\'s sync data to remote now? This can overwrite remote settings and custom-fonts.css.')) {
      return;
    }
    if (syncMode === 'pull' && !confirm('Pull remote sync data to this device now? This can overwrite local settings and custom-fonts.css.')) {
      return;
    }
    try {
      statusEl.textContent = 'Awaiting consent...';
      await ensureSyncDataCollectionConsent();
      statusEl.textContent = syncMode === 'push'
        ? 'Pushing...'
        : (syncMode === 'pull' ? 'Pulling...' : 'Syncing...');
      const res = await runTrackedSyncMessage('affoSyncNow', { mode: syncMode });
      if (res.skipped) {
        statusEl.textContent = getSyncSkippedMessage(res);
      } else {
        statusEl.textContent = syncMode === 'push'
          ? 'Pushed to remote'
          : (syncMode === 'pull' ? 'Pulled to local' : 'Synced');
      }
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
      await updateSyncConnectionState();
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 4000);
      await updateSyncConnectionState();
      await presentSyncFailureModal(e.message || String(e), () => syncNow(syncMode));
    }
  }

  async function saveGDriveFolderSuffix() {
    const suffix = (document.getElementById('gdrive-folder-suffix').value || '').trim();
    await browser.storage.local.set({ affoGDriveFolderSuffix: suffix });
  }

  async function saveWebDavFolderSuffix() {
    const suffix = (document.getElementById('webdav-folder-suffix').value || '').trim();
    await browser.storage.local.set({ affoWebDavFolderSuffix: suffix });
  }

  // ─── Other settings (unchanged) ──────────────────────────────────────

  async function load(){
    try {
      const data = await browser.storage.local.get([
        'affoApplyMap',
        'affoKnownSerif',
        'affoKnownSans',
        'affoPreservedFonts',
        'affoFontFaceOnlyDomains',
        'affoInlineApplyDomains',
        'affoAggressiveDomains',
        'affoWaitForItDomains',
        'affoApplyAfterParsingDomains',
        'affoIgnoreCommentsDomains',
        'affoBlockJavaScriptDomains',
        'affoSubstackRoulette',
        'affoSubstackRouletteSerif',
        'affoSubstackRouletteSans',
        'affoSubstackRouletteLineChangeEnabled',
        'affoSubstackRouletteLineChangeRules',
        'affoSubstackRouletteBeigeDisabledDomains',
        'affoFavorites',
        'affoFavoritesOrder',
        'affoToolbarEnabled',
        'affoToolbarWidth',
        'affoToolbarHeight',
        'affoToolbarPosition',
        'affoToolbarTransparency',
        'affoToolbarGap',
        'affoPageUpScrollOverlap',
        'affoPageUpLongpressOverlap',
        'affoIconTheme',
        'affoGDriveFolderSuffix',
        'affoWebDavFolderSuffix'
      ]);
      const serif = Array.isArray(data.affoKnownSerif) ? data.affoKnownSerif : DEFAULT_SERIF.slice();
      const sans = Array.isArray(data.affoKnownSans) ? data.affoKnownSans : DEFAULT_SANS.slice();
      document.getElementById('known-serif').value = toTextarea(serif);
      document.getElementById('known-sans').value = toTextarea(sans);
      const preserved = Array.isArray(data.affoPreservedFonts) ? data.affoPreservedFonts : DEFAULT_PRESERVED.slice();
      document.getElementById('preserved-fonts').value = toTextarea(preserved);
      const ffonly = Array.isArray(data.affoFontFaceOnlyDomains) ? data.affoFontFaceOnlyDomains : DEFAULT_FFONLY.slice();
      document.getElementById('ff-only-domains').value = toTextarea(ffonly);
      const inline = Array.isArray(data.affoInlineApplyDomains) ? data.affoInlineApplyDomains : DEFAULT_INLINE.slice();
      document.getElementById('inline-domains').value = toTextarea(inline);
      document.getElementById('font-path-scopes').value = Object.keys(data.affoApplyMap || {}).filter(key => key.includes('/')).sort().join('\n');
      const aggressive = Array.isArray(data.affoAggressiveDomains) ? data.affoAggressiveDomains : DEFAULT_AGGRESSIVE.slice();
      document.getElementById('aggressive-domains').value = toTextarea(aggressive);
      document.getElementById('apply-after-parsing-domains').value = toTextarea(Array.isArray(data.affoApplyAfterParsingDomains) ? data.affoApplyAfterParsingDomains : DEFAULT_APPLY_AFTER_PARSING);
      const waitforit = Array.isArray(data.affoWaitForItDomains) ? data.affoWaitForItDomains : DEFAULT_WAITFORIT.slice();
      document.getElementById('waitforit-domains').value = toTextarea(waitforit);
      const ignoreComments = Array.isArray(data.affoIgnoreCommentsDomains) ? data.affoIgnoreCommentsDomains : DEFAULT_IGNORE_COMMENTS.slice();
      document.getElementById('ignore-comments-domains').value = toTextarea(ignoreComments);
      const blockJavaScript = Array.isArray(data.affoBlockJavaScriptDomains) ? data.affoBlockJavaScriptDomains : DEFAULT_BLOCK_JAVASCRIPT.slice();
      document.getElementById('block-javascript-domains').value = toTextarea(blockJavaScript);
      const substackRouletteBeigeDisabled = Array.isArray(data.affoSubstackRouletteBeigeDisabledDomains) ? data.affoSubstackRouletteBeigeDisabledDomains : DEFAULT_SUBSTACK_ROULETTE_BEIGE_DISABLED.slice();
      document.getElementById('substack-roulette-beige-disabled-domains').value = toTextarea(substackRouletteBeigeDisabled);

      // Load Substack Roulette settings
      document.getElementById('substack-roulette-enabled').checked = data.affoSubstackRoulette !== false;
      document.getElementById('substack-roulette-line-change-enabled').checked = data.affoSubstackRouletteLineChangeEnabled !== false;
      document.getElementById('substack-roulette-line-change-rules').value = (Array.isArray(data.affoSubstackRouletteLineChangeRules) ? data.affoSubstackRouletteLineChangeRules : [
        { source: 'Spectral', target: 'Sroulette Serif' },
        { source: 'Roboto Slab', target: 'Sroulette Serif' },
        { source: 'SF Pro Display', target: 'Sroulette Sans' }
      ])
        .map(rule => `${rule.source} -> ${rule.target}`).join('\n');
      renderSubstackRouletteTable(
        data.affoFavorites || {},
        data.affoFavoritesOrder || [],
        data.affoSubstackRouletteSerif || [],
        data.affoSubstackRouletteSans || []
      );

      // Load toolbar settings with new defaults
      document.getElementById('toolbar-enabled').value = data.affoToolbarEnabled !== false ? 'true' : 'false'; // Default to true
      const width = data.affoToolbarWidth || DEFAULT_TOOLBAR_WIDTH;
      const height = data.affoToolbarHeight || DEFAULT_TOOLBAR_HEIGHT;
      const position = data.affoToolbarPosition !== undefined ? data.affoToolbarPosition : 50;
      const transparency = data.affoToolbarTransparency !== undefined ? data.affoToolbarTransparency : 0.2;
      const gap = data.affoToolbarGap || 0;
      const pageUpScrollOverlap = data.affoPageUpScrollOverlap !== undefined ? data.affoPageUpScrollOverlap : 80;
      const pageUpLongpressOverlap = data.affoPageUpLongpressOverlap !== undefined ? data.affoPageUpLongpressOverlap : 60;
      const pageUpScrollType = data.affoPageUpScrollType || 'smooth';
      const iconTheme = data.affoIconTheme || 'heroIcons';

      document.getElementById('toolbar-width').value = width;
      document.getElementById('toolbar-height').value = height;
      document.getElementById('toolbar-position').value = position;
      document.getElementById('toolbar-transparency').value = transparency;
      document.getElementById('toolbar-gap').value = gap;
      document.getElementById('pageup-scroll-overlap').value = pageUpScrollOverlap;
      document.getElementById('pageup-longpress-overlap').value = pageUpLongpressOverlap;
      document.getElementById('pageup-scroll-type').value = pageUpScrollType;
      document.getElementById('icon-theme').value = iconTheme;

      document.getElementById('toolbar-width-value').textContent = width + 'px';
      document.getElementById('toolbar-height-value').textContent = height + '%';
      document.getElementById('toolbar-position-value').textContent = position + '%';
      document.getElementById('toolbar-transparency-value').textContent = transparency;
      document.getElementById('toolbar-gap-value').textContent = gap + 'px';
      document.getElementById('pageup-scroll-overlap-value').textContent = pageUpScrollOverlap + 'px';
      document.getElementById('pageup-longpress-overlap-value').textContent = pageUpLongpressOverlap + 'px';

      // Update preview after loading settings
      updatePreviewAfterSave();

      // Apply icon theme and add click behaviors
      applyIconThemeToPreview();
      addPreviewClickBehaviors();

      // Load sync settings
      document.getElementById('gdrive-folder-suffix').value = data.affoGDriveFolderSuffix || '';
      document.getElementById('webdav-folder-suffix').value =
        data.affoWebDavFolderSuffix !== undefined
          ? (data.affoWebDavFolderSuffix || '')
          : (data.affoGDriveFolderSuffix || '');
      updateGDriveFolderPreview();
      updateWebDavFolderPreview();
      await updateSyncConnectionState();
    } catch (e) {}
  }

  async function saveSerif(){
    try {
      const raw = document.getElementById('known-serif').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoKnownSerif: list });
      const s = document.getElementById('status-serif'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveSans(){
    try {
      const raw = document.getElementById('known-sans').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoKnownSans: list });
      const s = document.getElementById('status-sans'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetSerif(){
    try {
      await browser.storage.local.set({ affoKnownSerif: DEFAULT_SERIF.slice() });
      document.getElementById('known-serif').value = toTextarea(DEFAULT_SERIF);
      const s = document.getElementById('status-serif'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetSans(){
    try {
      await browser.storage.local.set({ affoKnownSans: DEFAULT_SANS.slice() });
      document.getElementById('known-sans').value = toTextarea(DEFAULT_SANS);
      const s = document.getElementById('status-sans'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function savePreserved(){
    try {
      const raw = document.getElementById('preserved-fonts').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoPreservedFonts: list });
      const s = document.getElementById('status-preserved'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetPreserved(){
    try {
      await browser.storage.local.set({ affoPreservedFonts: DEFAULT_PRESERVED.slice() });
      document.getElementById('preserved-fonts').value = toTextarea(DEFAULT_PRESERVED);
      const s = document.getElementById('status-preserved'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveFFOnly(){
    try {
      const raw = document.getElementById('ff-only-domains').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoFontFaceOnlyDomains: list });
      const s = document.getElementById('status-ffonly'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetFFOnly(){
    try {
      await browser.storage.local.set({ affoFontFaceOnlyDomains: DEFAULT_FFONLY.slice() });
      document.getElementById('ff-only-domains').value = toTextarea(DEFAULT_FFONLY);
      const s = document.getElementById('status-ffonly'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveInline(){
    try {
      const raw = document.getElementById('inline-domains').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoInlineApplyDomains: list });
      const s = document.getElementById('status-inline'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetInline(){
    try {
      await browser.storage.local.set({ affoInlineApplyDomains: DEFAULT_INLINE.slice() });
      document.getElementById('inline-domains').value = toTextarea(DEFAULT_INLINE);
      const s = document.getElementById('status-inline'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveFontPathScopes() {
    const status = document.getElementById('status-font-path-scopes');
    try {
      const data = await browser.storage.local.get('affoApplyMap');
      const map = globalThis.AFFOScopeUtils.updatePathScopes(data.affoApplyMap || {}, document.getElementById('font-path-scopes').value.split(/\r?\n/));
      await browser.storage.local.set({ affoApplyMap: map });
      document.getElementById('font-path-scopes').value = Object.keys(map).filter(key => key.includes('/')).sort().join('\n');
      status.textContent = 'Saved. Reload open pages.';
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function saveAggressive(){
    try {
      const raw = document.getElementById('aggressive-domains').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoAggressiveDomains: list });
      const s = document.getElementById('status-aggressive'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetAggressive(){
    try {
      await browser.storage.local.set({ affoAggressiveDomains: DEFAULT_AGGRESSIVE.slice() });
      document.getElementById('aggressive-domains').value = toTextarea(DEFAULT_AGGRESSIVE);
      const s = document.getElementById('status-aggressive'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveApplyAfterParsingList(list, status) {
    const data = await browser.storage.local.get('affoWaitForItDomains');
    const waitforit = (data.affoWaitForItDomains || []).filter(domain => !list.includes(domain));
    await browser.storage.local.set({ affoApplyAfterParsingDomains: list, affoWaitForItDomains: waitforit });
    document.getElementById('apply-after-parsing-domains').value = toTextarea(list);
    document.getElementById('waitforit-domains').value = toTextarea(waitforit);
    const s = document.getElementById('status-apply-after-parsing');
    s.textContent = status;
    setTimeout(() => { s.textContent = ''; }, 1500);
  }

  async function saveApplyAfterParsing() {
    await saveApplyAfterParsingList(fromTextarea(document.getElementById('apply-after-parsing-domains').value), 'Saved');
  }

  async function resetApplyAfterParsing() {
    await saveApplyAfterParsingList(DEFAULT_APPLY_AFTER_PARSING.slice(), 'Reset');
  }

  async function saveWaitForIt(){
    try {
      const raw = document.getElementById('waitforit-domains').value;
      const list = fromTextarea(raw);
      const data = await browser.storage.local.get('affoApplyAfterParsingDomains');
      const early = (Array.isArray(data.affoApplyAfterParsingDomains) ? data.affoApplyAfterParsingDomains : DEFAULT_APPLY_AFTER_PARSING)
        .filter(domain => !list.includes(domain));
      await browser.storage.local.set({ affoWaitForItDomains: list, affoApplyAfterParsingDomains: early });
      document.getElementById('apply-after-parsing-domains').value = toTextarea(early);
      const s = document.getElementById('status-waitforit'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetWaitForIt(){
    try {
      await browser.storage.local.set({ affoWaitForItDomains: DEFAULT_WAITFORIT.slice() });
      document.getElementById('waitforit-domains').value = toTextarea(DEFAULT_WAITFORIT);
      const s = document.getElementById('status-waitforit'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveIgnoreComments(){
    try {
      const raw = document.getElementById('ignore-comments-domains').value;
      const list = fromTextarea(raw);
      await browser.storage.local.set({ affoIgnoreCommentsDomains: list });
      const s = document.getElementById('status-ignore-comments'); s.textContent = 'Saved'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function resetIgnoreComments(){
    try {
      await browser.storage.local.set({ affoIgnoreCommentsDomains: DEFAULT_IGNORE_COMMENTS.slice() });
      document.getElementById('ignore-comments-domains').value = toTextarea(DEFAULT_IGNORE_COMMENTS);
      const s = document.getElementById('status-ignore-comments'); s.textContent = 'Reset'; setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {}
  }

  async function saveBlockJavaScript(){
    try {
      const raw = document.getElementById('block-javascript-domains').value;
      const list = AFFOBlockJavascriptUtils.normalizeDomains(fromTextarea(raw));
      await browser.storage.local.set({ affoBlockJavaScriptDomains: list });
      document.getElementById('block-javascript-domains').value = toTextarea(list);
      const s = document.getElementById('status-block-javascript'); s.textContent = 'Saved — reload affected pages'; setTimeout(() => { s.textContent = ''; }, 2500);
    } catch (e) {}
  }

  async function resetBlockJavaScript(){
    try {
      await browser.storage.local.set({ affoBlockJavaScriptDomains: DEFAULT_BLOCK_JAVASCRIPT.slice() });
      document.getElementById('block-javascript-domains').value = toTextarea(DEFAULT_BLOCK_JAVASCRIPT);
      const s = document.getElementById('status-block-javascript'); s.textContent = 'Reset — reload affected pages'; setTimeout(() => { s.textContent = ''; }, 2500);
    } catch (e) {}
  }

  async function clearFontCache(){
    try {
      const statusEl = document.getElementById('status-cache');
      statusEl.textContent = 'Clearing cache...';

      const response = await browser.runtime.sendMessage({ type: 'clearFontCache' });
      if (!response || response.ok !== true) {
        throw new Error(response && response.error ? response.error : 'Font cache clear failed');
      }

      statusEl.textContent = 'Font cache cleared';
      setTimeout(() => { statusEl.textContent = ''; }, 2000);

    } catch (e) {
      const statusEl = document.getElementById('status-cache');
      statusEl.textContent = 'Error: ' + e.message;
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
  }

  async function viewCacheInfo(){
    try {
      const statusEl = document.getElementById('status-cache');
      const info = await browser.runtime.sendMessage({ type: 'getFontCacheInfo' });
      if (!info || info.ok !== true) {
        throw new Error(info && info.error ? info.error : 'Font cache info unavailable');
      }

      if (info.count === 0) {
        statusEl.textContent = 'Cache is empty';
        setTimeout(() => { statusEl.textContent = ''; }, 2000);
        return;
      }

      const totalSize = info.totalSize || 0;
      const totalSizeMB = (totalSize / (1024 * 1024)).toFixed(2);
      const oldestEntry = info.oldestTimestamp || 0;
      const ageHours = oldestEntry ? ((Date.now() - oldestEntry) / (1000 * 60 * 60)).toFixed(1) : '0.0';

      statusEl.textContent = `Cache: ${info.count} fonts, ${totalSizeMB}MB, oldest: ${ageHours}h ago (${info.backend || 'cache'})`;
      setTimeout(() => { statusEl.textContent = ''; }, 5000);

    } catch (e) {
      const statusEl = document.getElementById('status-cache');
      statusEl.textContent = 'Error: ' + e.message;
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
  }

  async function refreshGfMetadata(){
    const statusEl = document.getElementById('status-gf-metadata');
    try {
      statusEl.textContent = 'Refreshing...';
      const res = await fetch('https://fonts.google.com/metadata/fonts', { credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const json = text.replace(/^\)\]\}'\n?/, '');
      let metadata;
      try {
        metadata = JSON.parse(json);
      } catch (e) {
        throw new Error('Failed to parse metadata: ' + e.message);
      }
      const families = (metadata.familyMetadataList || metadata.familyMetadata || metadata.families || [])
        .map(f => f && (f.family || f.name))
        .filter(Boolean);
      const timestamp = Date.now();
      await browser.storage.local.set({
        gfMetadataCache: metadata,
        gfMetadataTimestamp: timestamp,
        gfFamilyListCache: Array.from(new Set(families)),
        gfFamilyListTimestamp: timestamp
      });
      statusEl.textContent = 'Refreshed';
      setTimeout(() => { statusEl.textContent = ''; }, 2000);
    } catch (e) {
      statusEl.textContent = 'Error: ' + (e.message || e);
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
  }

  async function saveToolbar(){
    try {
      const enabled = document.getElementById('toolbar-enabled').value === 'true';
      const width = parseInt(document.getElementById('toolbar-width').value);
      const height = parseInt(document.getElementById('toolbar-height').value);
      const position = parseInt(document.getElementById('toolbar-position').value);
      const transparency = parseFloat(document.getElementById('toolbar-transparency').value);
      const gap = parseInt(document.getElementById('toolbar-gap').value);
      const pageUpScrollOverlap = parseInt(document.getElementById('pageup-scroll-overlap').value);
      const pageUpLongpressOverlap = parseInt(document.getElementById('pageup-longpress-overlap').value);
      const pageUpScrollType = document.getElementById('pageup-scroll-type').value;
      const iconTheme = document.getElementById('icon-theme').value;

      await browser.storage.local.set({
        affoToolbarEnabled: enabled,
        affoToolbarWidth: width,
        affoToolbarHeight: height,
        affoToolbarPosition: position,
        affoToolbarTransparency: transparency,
        affoToolbarGap: gap,
        affoPageUpScrollOverlap: pageUpScrollOverlap,
        affoPageUpLongpressOverlap: pageUpLongpressOverlap,
        affoPageUpScrollType: pageUpScrollType,
        affoIconTheme: iconTheme
      });

      const s = document.getElementById('status-toolbar');
      s.textContent = 'Saved';
      setTimeout(() => { s.textContent = ''; }, 1500);
    } catch (e) {
      const s = document.getElementById('status-toolbar');
      s.textContent = 'Error: ' + e.message;
      setTimeout(() => { s.textContent = ''; }, 3000);
    }
  }

  function updateToolbarValues() {
    const width = document.getElementById('toolbar-width').value;
    const height = document.getElementById('toolbar-height').value;
    const position = document.getElementById('toolbar-position').value;
    const transparency = document.getElementById('toolbar-transparency').value;
    const gap = document.getElementById('toolbar-gap').value;
    const pageUpScrollOverlap = document.getElementById('pageup-scroll-overlap').value;
    const pageUpLongpressOverlap = document.getElementById('pageup-longpress-overlap').value;

    document.getElementById('toolbar-width-value').textContent = width + 'px';
    document.getElementById('toolbar-height-value').textContent = height + '%';
    document.getElementById('toolbar-position-value').textContent = position + '%';
    document.getElementById('toolbar-transparency-value').textContent = transparency;
    document.getElementById('toolbar-gap-value').textContent = gap + 'px';
    document.getElementById('pageup-scroll-overlap-value').textContent = pageUpScrollOverlap + 'px';
    document.getElementById('pageup-longpress-overlap-value').textContent = pageUpLongpressOverlap + 'px';

    // Don't update preview in real-time - only on save
  }

  async function resetAllSettings(){
    try {
      // Show confirmation dialog
      const confirmed = confirm(
        'Are you sure you want to reset all local settings?\n\n' +
        'This will clear:\n' +
        '• All applied fonts from websites\n' +
        '• All saved font configurations\n' +
        '• Local desktop font names\n' +
        '• Known serif/sans family lists\n' +
        '• Advanced domain behavior lists\n' +
        '• Toolbar settings\n' +
        '• Google Drive connection\n' +
        '• Extension state and preferences\n\n' +
        'This action cannot be undone.'
      );

      if (!confirmed) return;

      const statusEl = document.getElementById('status-reset-all');
      statusEl.textContent = 'Clearing...';

      // Clear all extension storage
      await browser.storage.local.clear();

      // Reset all form values to defaults
      document.getElementById('known-serif').value = toTextarea(DEFAULT_SERIF);
      document.getElementById('known-sans').value = toTextarea(DEFAULT_SANS);
      document.getElementById('local-fonts-editor').value = '';
      document.getElementById('preserved-fonts').value = toTextarea(DEFAULT_PRESERVED);
      document.getElementById('ff-only-domains').value = toTextarea(DEFAULT_FFONLY);
      document.getElementById('inline-domains').value = toTextarea(DEFAULT_INLINE);
      document.getElementById('aggressive-domains').value = toTextarea(DEFAULT_AGGRESSIVE);
      document.getElementById('apply-after-parsing-domains').value = toTextarea(DEFAULT_APPLY_AFTER_PARSING);
      document.getElementById('waitforit-domains').value = toTextarea(DEFAULT_WAITFORIT);
      document.getElementById('ignore-comments-domains').value = toTextarea(DEFAULT_IGNORE_COMMENTS);
      document.getElementById('block-javascript-domains').value = toTextarea(DEFAULT_BLOCK_JAVASCRIPT);
      document.getElementById('substack-roulette-beige-disabled-domains').value = toTextarea(DEFAULT_SUBSTACK_ROULETTE_BEIGE_DISABLED);

      // Reset toolbar settings to defaults
      document.getElementById('toolbar-enabled').value = 'true';
      document.getElementById('toolbar-width').value = DEFAULT_TOOLBAR_WIDTH;
      document.getElementById('toolbar-height').value = DEFAULT_TOOLBAR_HEIGHT;
      document.getElementById('toolbar-position').value = 50;
      document.getElementById('toolbar-transparency').value = 0.2;
      document.getElementById('toolbar-gap').value = 0;
      document.getElementById('pageup-scroll-overlap').value = 80;
      document.getElementById('pageup-longpress-overlap').value = 60;
      document.getElementById('pageup-scroll-type').value = 'smooth';
      document.getElementById('icon-theme').value = 'heroIcons';
      updateToolbarValues();

      // Reset Substack Roulette
      document.getElementById('substack-roulette-enabled').checked = true;
      document.getElementById('substack-roulette-line-change-enabled').checked = true;
      document.getElementById('substack-roulette-line-change-rules').value = 'Spectral -> Sroulette Serif\nRoboto Slab -> Sroulette Serif\nSF Pro Display -> Sroulette Sans';
      const rouletteTbody = document.getElementById('substack-roulette-tbody');
      if (rouletteTbody) rouletteTbody.innerHTML = '';
      const rouletteEmpty = document.getElementById('substack-roulette-empty');
      if (rouletteEmpty) rouletteEmpty.style.display = 'block';
      await browser.storage.local.remove('affoSubstackRouletteBrightness');

      // Reset sync UI
      document.getElementById('gdrive-folder-suffix').value = '';
      document.getElementById('webdav-folder-suffix').value = '';
      updateGDriveFolderPreview();
      updateWebDavFolderPreview();
      await updateSyncConnectionState();

      statusEl.textContent = 'All settings reset successfully';
      setTimeout(() => { statusEl.textContent = ''; }, 3000);

    } catch (e) {
      const statusEl = document.getElementById('status-reset-all');
      statusEl.textContent = 'Error: ' + e.message;
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
  }

  document.addEventListener('DOMContentLoaded', function(){
    initTabs();
    load();
    setupFontScan();
    setupCustomAxisScan();
    const showAxisSettings = () => {
      if (window.location.hash !== '#axis-overrides') return;
      document.getElementById('customTab').click();
      document.getElementById('axis-overrides').scrollIntoView();
      document.getElementById('scan-custom-axes').focus({ preventScroll: true });
    };
    showAxisSettings();
    window.addEventListener('hashchange', showAxisSettings);
    const localAxisFile = document.getElementById('local-axis-file');
    document.getElementById('read-local-axes').addEventListener('click', () => localAxisFile.click());
    localAxisFile.addEventListener('change', readLocalAxes);
    document.getElementById('save-local-fonts').addEventListener('click', saveLocalFonts);
    document.getElementById('save-css').addEventListener('click', saveCustomCss);
    document.getElementById('reset-css').addEventListener('click', resetCustomCss);
    setupImportExportButton('import-css', () => {
      document.getElementById('custom-css-file-input').click();
    }, exportCustomCssFile);
    document.getElementById('custom-css-file-input').addEventListener('change', importCustomCssFile);
    axisFamily.addEventListener('change', compareAxes);
    document.getElementById('refresh-axes').addEventListener('click', () => refreshAxisFamilies());
    axisEditor.addEventListener('input', () => {
      document.getElementById('axes-status').textContent = '';
      compareAxes();
    });
    copyAxes.addEventListener('click', () => {
      const family = axisFamilies.get(axisFamily.value);
      const count = copyDetectedAxes(family.name, family.metadata);
      compareAxes();
      document.getElementById('axes-status').textContent =
        `Copied ${count} ${count === 1 ? 'axis' : 'axes'} for ${family.name}. Save to apply.`;
      axisEditor.focus();
    });
    document.getElementById('save-axes').addEventListener('click', saveCustomAxes);
    document.getElementById('reset-axes').addEventListener('click', resetCustomAxes);
    setupImportExportButton('import-axes', () => {
      document.getElementById('custom-axes-file-input').click();
    }, exportCustomAxesFile);
    document.getElementById('custom-axes-file-input').addEventListener('change', importCustomAxesFile);
    document.getElementById('save-serif').addEventListener('click', saveSerif);
    document.getElementById('save-sans').addEventListener('click', saveSans);
    document.getElementById('reset-serif').addEventListener('click', resetSerif);
    document.getElementById('reset-sans').addEventListener('click', resetSans);
    document.getElementById('save-preserved').addEventListener('click', savePreserved);
    document.getElementById('reset-preserved').addEventListener('click', resetPreserved);
    document.getElementById('save-ffonly').addEventListener('click', saveFFOnly);
    document.getElementById('reset-ffonly').addEventListener('click', resetFFOnly);
    document.getElementById('save-inline').addEventListener('click', saveInline);
    document.getElementById('reset-inline').addEventListener('click', resetInline);
    document.getElementById('save-font-path-scopes').addEventListener('click', saveFontPathScopes);
    document.getElementById('save-aggressive').addEventListener('click', saveAggressive);
    document.getElementById('reset-aggressive').addEventListener('click', resetAggressive);
    document.getElementById('save-apply-after-parsing').addEventListener('click', saveApplyAfterParsing);
    document.getElementById('reset-apply-after-parsing').addEventListener('click', resetApplyAfterParsing);
    document.getElementById('save-waitforit').addEventListener('click', saveWaitForIt);
    document.getElementById('reset-waitforit').addEventListener('click', resetWaitForIt);
    document.getElementById('save-ignore-comments').addEventListener('click', saveIgnoreComments);
    document.getElementById('reset-ignore-comments').addEventListener('click', resetIgnoreComments);
    document.getElementById('save-block-javascript').addEventListener('click', saveBlockJavaScript);
    document.getElementById('reset-block-javascript').addEventListener('click', resetBlockJavaScript);
    document.getElementById('save-substack-roulette').addEventListener('click', saveSubstackRoulette);
    document.getElementById('save-substack-roulette-line-change').addEventListener('click', saveSubstackRouletteLineChange);
    document.getElementById('save-toolbar').addEventListener('click', function() {
      saveToolbar();
      updatePreviewAfterSave();
      applyIconThemeToPreview();
    });
    document.getElementById('toolbar-width').addEventListener('input', updateToolbarValues);
    document.getElementById('toolbar-height').addEventListener('input', updateToolbarValues);
    document.getElementById('toolbar-position').addEventListener('input', updateToolbarValues);
    document.getElementById('toolbar-transparency').addEventListener('input', updateToolbarValues);
    document.getElementById('toolbar-gap').addEventListener('input', updateToolbarValues);
    document.getElementById('pageup-scroll-overlap').addEventListener('input', updateToolbarValues);
    document.getElementById('pageup-longpress-overlap').addEventListener('input', updateToolbarValues);
    document.getElementById('clear-font-cache').addEventListener('click', clearFontCache);
    document.getElementById('view-cache-info').addEventListener('click', viewCacheInfo);
    document.getElementById('refresh-gf-metadata').addEventListener('click', refreshGfMetadata);
    document.getElementById('reset-all-settings').addEventListener('click', resetAllSettings);

    // Cloud sync handlers
    document.getElementById('sync-backend-select').addEventListener('change', function() {
      handleSyncBackendSelectionChange(this.value);
    });
    document.getElementById('gdrive-connect').addEventListener('click', connectGDrive);
    document.getElementById('gdrive-disconnect').addEventListener('click', disconnectGDrive);
    document.getElementById('webdav-connect').addEventListener('click', connectWebDav);
    document.getElementById('webdav-test').addEventListener('click', testWebDav);
    document.getElementById('webdav-anonymous').addEventListener('change', function() {
      const disabled = this.checked;
      document.getElementById('webdav-username').disabled = disabled;
      document.getElementById('webdav-password').disabled = disabled;
    });
    document.getElementById('sync-now').addEventListener('click', () => syncNow('merge'));
    document.getElementById('sync-push').addEventListener('click', () => syncNow('push'));
    document.getElementById('sync-pull').addEventListener('click', () => syncNow('pull'));
    setupLongPressTooltips('.sync-icon-button');
    document.getElementById('gdrive-folder-suffix').addEventListener('input', function() {
      updateGDriveFolderPreview();
      saveGDriveFolderSuffix();
    });
    document.getElementById('webdav-folder-suffix').addEventListener('input', function() {
      updateWebDavFolderPreview();
      saveWebDavFolderSuffix();
    });
    document.getElementById('sync-failure-ignore').addEventListener('click', hideSyncFailureModal);
    document.getElementById('sync-failure-retry').addEventListener('click', runSyncModalPrimaryAction);

    browser.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.type !== 'affoSyncFailed') return;

      (async () => {
        const statusEl = document.getElementById('status-sync');
        if (statusEl) {
          statusEl.textContent = 'Auto sync failed';
          setTimeout(() => { statusEl.textContent = ''; }, 4000);
        }

        await updateSyncConnectionState();
        await presentSyncFailureModal(msg.error || 'Auto sync failed', async () => {
          const retryRes = await runTrackedSyncMessage('affoSyncRetry');
          if (retryRes.skipped) {
            throw new Error(getSyncSkippedMessage(retryRes));
          }
          const okStatusEl = document.getElementById('status-sync');
          if (okStatusEl) {
            okStatusEl.textContent = 'Sync retry succeeded';
            setTimeout(() => { okStatusEl.textContent = ''; }, 2500);
          }
          await updateSyncConnectionState();
        });
      })().catch(() => { });
    });

    if (browser.storage && browser.storage.onChanged && typeof browser.storage.onChanged.addListener === 'function') {
      browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (
          changes.affoSyncBackend ||
          changes.affoGDriveTokens ||
          changes.affoWebDavConfig ||
          changes.affoSyncMeta ||
          changes[GDRIVE_AUTH_STATUS_KEY]
        ) {
          updateSyncConnectionState().catch(() => { });
        }
      });
    }

    // Icon theme will only apply on save, not on change
  });
})();
