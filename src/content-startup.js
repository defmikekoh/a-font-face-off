// Share document-start reads until content.js has a usable DOM. Discard the
// snapshot on changes during parsing and never retain the full map per tab.
(() => {
    'use strict';
    const toolbarKeys = ['affoApplyMap', 'affoCurrentView', 'affoWaitForItDomains', 'affoSubstackRoulette'];
    const keys = [
        ...toolbarKeys,
        'affoCurrentMode', 'affoLocalFonts',
        'affoApplyAfterParsingDomains', 'affoIgnoreCommentsDomains', 'affoPreservedFonts', 'affoDetectionSkipFonts'
    ];
    const fontKeys = [
        'affoFontFaceOnlyDomains', 'affoInlineApplyDomains',
        'affoKnownSerif', 'affoKnownSans',
        'affoSubstackRouletteLineChangeEnabled',
        'affoSubstackRouletteLineChangeRules', 'affoSubstackRouletteBeigeDisabledDomains'
    ];
    const poolKeys = ['affoSubstackRouletteSerif', 'affoSubstackRouletteSans', 'affoFavorites'];
    let snapshot;
    let fonts;
    let pools;
    let finished = false;

    function invalidate(changes, area) {
        if (area !== 'local') return;
        if (keys.some(key => key in changes)) snapshot = null;
        if (fontKeys.some(key => key in changes)) fonts = null;
        if (poolKeys.some(key => key in changes)) pools = null;
    }
    browser.storage.onChanged.addListener(invalidate);

    function read() {
        if (finished) return browser.storage.local.get(keys);
        return snapshot ||= browser.storage.local.get(keys);
    }

    // Keep font classification settings off the critical path for warming.
    function readFonts() {
        return fonts ||= browser.storage.local.get(fontKeys);
    }

    function readToolbar() {
        return finished ? browser.storage.local.get(toolbarKeys) : read();
    }

    function readPools() {
        if (finished) return browser.storage.local.get(poolKeys);
        return pools ||= browser.storage.local.get(poolKeys);
    }

    async function take(isSubstack) {
        while (!finished) {
            const pending = read();
            const fontRead = readFonts();
            const [data, settings] = await Promise.all([pending, fontRead]);
            const entry = globalThis.AFFOScopeUtils.getEntry(data.affoApplyMap, location);
            const auto = !entry && data.affoSubstackRoulette !== false &&
                settings.affoSubstackRouletteLineChangeEnabled === false && isSubstack();
            const poolRead = auto || AFFOSroulette.hasIntent(entry) ? readPools() : null;
            const extra = poolRead && await poolRead;
            if (pending !== snapshot || fontRead !== fonts || (poolRead && poolRead !== pools)) continue;
            browser.storage.onChanged.removeListener(invalidate);
            finished = true;
            snapshot = fonts = pools = null;
            return { ...data, ...settings, ...extra };
        }
        throw new Error('Startup settings already consumed');
    }

    globalThis.AFFOStartup = { read, readFonts, readToolbar, readPools, take };
})();
