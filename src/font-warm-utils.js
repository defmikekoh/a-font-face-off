/* global module */
/* font-warm-utils.js — selection helpers for document-start font warming.
 *
 * Loaded as a plain script in content pages and exported for Node tests.
 */

function affoGetStoredFontConfigsToWarm(entry, currentView, currentMode) {
    if (!entry || typeof entry !== 'object') return [];

    const line = Array.isArray(entry.lineChange) ? entry.lineChange.map(rule => rule?.target) : [];
    const groups = {
        'body-contact': [entry.body],
        'third-man-in': [entry.serif, entry.sans, entry.mono],
        'line-change': line
    };
    // The scope normally contains just one applied mode. Only use global
    // state to disambiguate mixed legacy or synced entries.
    for (const mode of Object.keys(groups)) {
        groups[mode] = groups[mode].filter(config => config?.fontName && config.kind !== 'sroulette');
    }
    for (const mode of [currentView, currentMode]) {
        if (Object.hasOwn(groups, mode) && groups[mode].length) return groups[mode];
    }
    return Object.values(groups).flat();
}

var AFFOFontWarmUtils = {
    getStoredFontConfigsToWarm: affoGetStoredFontConfigsToWarm
};

if (typeof globalThis !== 'undefined') {
    globalThis.AFFOFontWarmUtils = AFFOFontWarmUtils;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = AFFOFontWarmUtils;
}
