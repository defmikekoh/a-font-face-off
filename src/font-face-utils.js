/* font-face-utils.js — helpers for parsing @font-face descriptors.
 *
 * Loaded as a plain script in browser contexts and exported for Node tests.
 */

function getDescriptorValue(cssText, descriptorName) {
    var source = String(cssText || '');
    var pattern = new RegExp('(^|[;{\\s])' + descriptorName + '\\s*:', 'i');
    var searchOffset = 0;
    var value = '';
    var match;

    // The last declaration wins inside an @font-face block. This matters for
    // legacy rules that declare an EOT-only src first, followed by a modern
    // comma-separated src declaration.
    while ((match = pattern.exec(source.slice(searchOffset)))) {
        var matchStart = searchOffset + match.index;
        var index = matchStart + match[0].length;
        var start = index;
        var quote = '';
        var parenDepth = 0;
        var escaped = false;

        for (; index < source.length; index++) {
            var ch = source[index];

            if (escaped) {
                escaped = false;
                continue;
            }

            if (ch === '\\') {
                escaped = true;
                continue;
            }

            if (quote) {
                if (ch === quote) quote = '';
                continue;
            }

            if (ch === '"' || ch === "'") {
                quote = ch;
                continue;
            }

            if (ch === '(') {
                parenDepth++;
                continue;
            }

            if (ch === ')' && parenDepth > 0) {
                parenDepth--;
                continue;
            }

            if (ch === ';' && parenDepth === 0) break;
        }

        value = source.slice(start, index).trim();
        searchOffset = index + 1;
    }

    return value;
}

function normalizeFontFormat(value) {
    var normalized = String(value || '').trim().toLowerCase().replace(/^['"]|['"]$/g, '');
    if (normalized === 'woff2') return 'woff2';
    if (normalized === 'woff') return 'woff';
    if (normalized === 'opentype' || normalized === 'otf') return 'otf';
    if (normalized === 'truetype' || normalized === 'ttf') return 'ttf';
    if (normalized === 'embedded-opentype' || normalized === 'eot') return 'eot';
    if (normalized === 'svg') return 'svg';
    return '';
}

function getFontFormat(value, formatHint) {
    var hinted = normalizeFontFormat(formatHint);
    if (hinted) return hinted;

    var source = String(value || '').trim();
    var dataHeader = /^data:([^;,]*)/i.exec(source);
    if (dataHeader) {
        var mime = dataHeader[1].toLowerCase();
        if (/woff2/.test(mime)) return 'woff2';
        if (/woff/.test(mime)) return 'woff';
        if (/opentype|\botf\b/.test(mime)) return 'otf';
        if (/truetype|\bttf\b/.test(mime)) return 'ttf';
        if (/embedded-opentype|eot/.test(mime)) return 'eot';
        if (/svg/.test(mime)) return 'svg';
    }

    var path = source.split(/[?#]/, 1)[0].toLowerCase();
    var extension = /\.([a-z0-9]+)$/.exec(path);
    return extension ? normalizeFontFormat(extension[1]) : '';
}

function getFontMimeType(format) {
    var normalized = normalizeFontFormat(format);
    if (normalized === 'woff2') return 'font/woff2';
    if (normalized === 'woff') return 'font/woff';
    if (normalized === 'otf') return 'font/otf';
    if (normalized === 'ttf') return 'font/ttf';
    return 'application/octet-stream';
}

function splitCssSourceList(value) {
    var source = String(value || '');
    var parts = [];
    var start = 0;
    var quote = '';
    var parenDepth = 0;
    var escaped = false;
    for (var index = 0; index < source.length; index++) {
        var ch = source[index];
        if (escaped) {
            escaped = false;
        } else if (ch === '\\') {
            escaped = true;
        } else if (quote) {
            if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '(') {
            parenDepth++;
        } else if (ch === ')' && parenDepth > 0) {
            parenDepth--;
        } else if (ch === ',' && parenDepth === 0) {
            parts.push(source.slice(start, index).trim());
            start = index + 1;
        }
    }
    parts.push(source.slice(start).trim());
    return parts.filter(Boolean);
}

function extractFontFaceSources(block) {
    var src = getDescriptorValue(block, 'src');
    if (!src) return [];

    return splitCssSourceList(src).map(function(part) {
        var urlMatch = part.match(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i);
        if (!urlMatch) return null;
        var url = (urlMatch[1] || urlMatch[2] || urlMatch[3] || '').trim();
        if (!url) return null;
        var formatMatch = part.match(/format\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i);
        var formatHint = formatMatch && (formatMatch[1] || formatMatch[2] || formatMatch[3] || '');
        var format = getFontFormat(url, formatHint);
        return {
            url: url,
            format: format,
            mimeType: getFontMimeType(format),
            supported: format !== 'eot' && format !== 'svg'
        };
    }).filter(Boolean);
}

function extractFontFaceSrcUrl(block) {
    var sources = extractFontFaceSources(block);
    var selected = sources.find(function(source) { return source.supported; });
    return selected ? selected.url : '';
}

function getFontFaceSource(block) {
    var sources = extractFontFaceSources(block);
    return sources.find(function(source) { return source.supported; }) || null;
}

function parseFontFaceWeightDescriptor(block) {
    var rawWeight = getDescriptorValue(block, 'font-weight') || '400';
    var normalized = rawWeight.toLowerCase();
    if (normalized === 'normal') return { descriptor: '400', min: 400, max: 400 };
    if (normalized === 'bold') return { descriptor: '700', min: 700, max: 700 };

    var numericWeights = rawWeight.match(/\d+/g);
    if (!numericWeights || numericWeights.length === 0) {
        return { descriptor: '400', min: 400, max: 400 };
    }

    var min = Number(numericWeights[0]);
    var max = Number(numericWeights[numericWeights.length > 1 ? 1 : 0]);
    if (!isFinite(min) || !isFinite(max)) {
        return { descriptor: '400', min: 400, max: 400 };
    }
    if (max < min) {
        var swap = min;
        min = max;
        max = swap;
    }
    return {
        descriptor: numericWeights.length > 1 ? min + ' ' + max : String(min),
        min: min,
        max: max,
    };
}

function parseUnicodeRanges(rangeText) {
    if (!rangeText) return [];
    return String(rangeText).split(',').map(function(part) {
        var cleaned = part.trim().replace(/u\+/i, '');
        if (!cleaned) return null;
        if (cleaned.indexOf('?') !== -1 && cleaned.indexOf('-') === -1) {
            return [
                parseInt(cleaned.replace(/\?/g, '0'), 16),
                parseInt(cleaned.replace(/\?/g, 'F'), 16),
            ];
        }
        if (cleaned.indexOf('-') !== -1) {
            var parts = cleaned.split('-');
            return [parseInt(parts[0], 16), parseInt(parts[1], 16)];
        }
        var value = parseInt(cleaned, 16);
        return [value, value];
    }).filter(function(range) {
        return range && isFinite(range[0]) && isFinite(range[1]);
    });
}

function extractFontFaceEntries(cssText, { includeSources = false } = {}) {
    var entries = [];
    var faceRegex = /@font-face\s*{[^}]*}/gi;
    var match;
    while ((match = faceRegex.exec(String(cssText || ''))) !== null) {
        var block = match[0];
        const sources = extractFontFaceSources(block).filter(candidate => candidate.supported);
        const source = sources[0];
        if (!source) continue;
        var unicodeRange = getDescriptorValue(block, 'unicode-range');
        entries.push({
            ...(includeSources ? { sources } : {}),
            url: source.url,
            format: source.format,
            mimeType: source.mimeType,
            ranges: parseUnicodeRanges(unicodeRange),
            unicodeRange: unicodeRange,
            weightInfo: parseFontFaceWeightDescriptor(block),
            style: (getDescriptorValue(block, 'font-style') || 'normal').toLowerCase(),
            stretch: getDescriptorValue(block, 'font-stretch'),
        });
    }
    return entries;
}

function getConfiguredFontFaceWeight(fontConfig) {
    var config = fontConfig || {};
    if (config.fontWeight != null && isFinite(Number(config.fontWeight))) {
        return Number(config.fontWeight);
    }
    if (config.variableAxes && config.variableAxes.wght != null && isFinite(Number(config.variableAxes.wght))) {
        return Number(config.variableAxes.wght);
    }
    return 400;
}

function getConfiguredFontFaceStyle(fontConfig) {
    var config = fontConfig || {};
    if (config.fontStyle === 'italic') return 'italic';
    if (config.variableAxes && config.variableAxes.ital != null && Number(config.variableAxes.ital) >= 1) return 'italic';
    return 'normal';
}

function weightRangeContains(weightInfo, weight) {
    return !!(weightInfo && weight >= weightInfo.min && weight <= weightInfo.max);
}

function styleMatchesConfigured(entryStyle, configuredStyle) {
    var style = entryStyle || 'normal';
    if (style === configuredStyle) return true;
    return configuredStyle === 'italic' && style.indexOf('oblique') === 0;
}

// Shared punctuation, currency and shaping controls occur in many script subsets.
// Only ASCII letters identify a primary Latin face.
function coversBasicLatin(ranges) {
    return ranges.some(function([start, end]) {
        return (start <= 0x5A && end >= 0x41) || (start <= 0x7A && end >= 0x61);
    });
}

function indexFontFaceRanges(entries) {
    const byUrl = new Map();
    for (const entry of entries) {
        if (!byUrl.has(entry.url)) byUrl.set(entry.url, []);
        for (const range of entry.ranges) byUrl.get(entry.url).push(range);
    }
    return byUrl;
}

function classifyFontFaceUrlsByUnicodeRange(urls, entries) {
    const byUrl = indexFontFaceRanges(entries);
    const extended = [[0x0100, 0x024F], [0x1E00, 0x1EFF], [0x2100, 0x214F],
        [0x2150, 0x218F], [0xFB00, 0xFB06]];
    const latinUrls = [], latinExtUrls = [], otherUrls = [];
    for (const url of urls) {
        const ranges = byUrl.get(url) || [];
        if (coversBasicLatin(ranges)) {
            latinUrls.push(url);
        } else if (ranges.some(([start, end]) => extended.some(([lo, hi]) => start <= hi && end >= lo))) {
            latinExtUrls.push(url);
        } else {
            otherUrls.push(url);
        }
    }
    return { latinUrls, latinExtUrls, otherUrls };
}

function selectUrlsByUnicodeRange(urls, entries, neededCodePoints, options = {}) {
    const unique = [...new Set(urls)];
    const byUrl = indexFontFaceRanges(entries);
    // ZWJ and ZWNJ alone do not identify a script. Keep them in the original
    // text for shaping, and let the surrounding letters select the font.
    const points = Array.from(neededCodePoints).filter(cp => cp !== 0x200C && cp !== 0x200D);
    const scored = [];
    for (const url of unique) {
        const ranges = byUrl.get(url);
        if (!ranges?.length) continue;
        let score = 0;
        for (const cp of points) {
            for (const range of ranges) {
                if (cp >= range[0] && cp <= range[1]) {
                    score++;
                    break;
                }
            }
        }
        if (score) scored.push({ url, score });
    }
    const limit = options.maxUrls || unique.length;
    if (scored.length) {
        return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(item => item.url);
    }
    if (options.fallbackWhenNoMatch === false) return [];

    // With no range information we cannot distinguish subsets from separate weights.
    const unrestricted = unique.filter(url => !byUrl.get(url)?.length);
    if (unrestricted.length) return unrestricted.slice(0, limit);
    const latin = unique.filter(url => coversBasicLatin(byUrl.get(url)));
    const candidates = latin.length ? latin : unique;
    return sortFontFaceUrlsForConfig(candidates, entries, options.fontConfig).slice(0, 1);
}

function getFontFaceEntryPriority(entry, fontConfig) {
    var configuredWeight = getConfiguredFontFaceWeight(fontConfig);
    var configuredStyle = getConfiguredFontFaceStyle(fontConfig);
    var stylePriority = styleMatchesConfigured(entry.style, configuredStyle) ? 0 : 10;
    var weightPriority = weightRangeContains(entry.weightInfo, configuredWeight) ? 0 :
        (weightRangeContains(entry.weightInfo, 700) ? 1 : 2);
    return stylePriority + weightPriority;
}

function sortFontFaceUrlsForConfig(urls, entries, fontConfig) {
    var entriesByUrl = {};
    (entries || []).forEach(function(entry) {
        if (!entriesByUrl[entry.url]) entriesByUrl[entry.url] = [];
        entriesByUrl[entry.url].push(entry);
    });
    return (urls || []).map(function(url, index) {
        var urlEntries = entriesByUrl[url] || [];
        var priority = urlEntries.length ? Math.min.apply(null, urlEntries.map(function(entry) {
            return getFontFaceEntryPriority(entry, fontConfig);
        })) : 99;
        return { url: url, index: index, priority: priority };
    }).sort(function(a, b) {
        return a.priority - b.priority || a.index - b.index;
    }).map(function(item) {
        return item.url;
    });
}

function selectFontFaceWarmUrl(cssText, fontConfig) {
    var entries = extractFontFaceEntries(cssText);
    if (entries.length === 0) return { url: '' };
    var configuredWeight = getConfiguredFontFaceWeight(fontConfig);
    var configuredStyle = getConfiguredFontFaceStyle(fontConfig);
    var matching = entries.filter(function(entry) {
        return styleMatchesConfigured(entry.style, configuredStyle) &&
            weightRangeContains(entry.weightInfo, configuredWeight);
    });
    if (matching.length === 0) {
        matching = entries.filter(function(entry) {
            return weightRangeContains(entry.weightInfo, configuredWeight);
        });
    }
    if (matching.length === 0) matching = entries.slice();

    var latin = matching.filter(function(entry) {
        return coversBasicLatin(entry.ranges);
    });
    var candidates = latin.length ? latin : matching;
    var orderedUrls = sortFontFaceUrlsForConfig(candidates.map(function(entry) {
        return entry.url;
    }), candidates, fontConfig);
    var selectedUrl = orderedUrls[0] || '';
    var selected = candidates.find(function(entry) { return entry.url === selectedUrl; });
    return {
        url: selectedUrl,
        weight: selected && selected.weightInfo ? selected.weightInfo.descriptor : '',
        style: selected ? selected.style : '',
        unicodeRange: selected ? selected.unicodeRange : '',
    };
}

// Rank styles first, then follow CSS weight matching (including the 400–500
// special case). Keep every matching unicode slice of the winning face.
function selectCustomFaces(jobs, weight, style) {
    function rank(job) {
        const actual = job.descriptors.style || 'normal';
        const styleRank = actual === style ? 0 : actual.startsWith('oblique') ? 1 : 2;
        const { min, max } = job.weightInfo;
        let distance = 0;
        if (min > weight) {
            distance = min - weight;
            if (weight < 400) distance += 1000;
            else if (weight <= 500 && min > 500) distance += 2000;
        } else if (max < weight) {
            distance = weight - max + (weight >= 400 ? 1000 : 0);
        }
        return styleRank * 4000 + distance;
    }
    const scores = jobs.map(rank);
    const best = Math.min(...scores);
    return jobs.filter((job, index) => scores[index] === best);
}

function customRangeMatches(ranges, text) {
    if (!ranges.length) return true;
    for (const value of text) {
        const cp = typeof value === 'number' ? value : value.codePointAt(0);
        if (ranges.some(([start, end]) => cp >= start && cp <= end)) return true;
    }
    return false;
}

var AFFOFontFaceUtils = {
    selectCustomFaces,
    customRangeMatches,
    extractFontFaceEntries: extractFontFaceEntries,
    extractFontFaceSources: extractFontFaceSources,
    getDescriptorValue: getDescriptorValue,
    extractFontFaceSrcUrl: extractFontFaceSrcUrl,
    getFontFaceSource: getFontFaceSource,
    getFontFormat: getFontFormat,
    getFontMimeType: getFontMimeType,
    getConfiguredFontFaceStyle: getConfiguredFontFaceStyle,
    getConfiguredFontFaceWeight: getConfiguredFontFaceWeight,
    parseFontFaceWeightDescriptor: parseFontFaceWeightDescriptor,
    parseUnicodeRanges: parseUnicodeRanges,
    classifyFontFaceUrlsByUnicodeRange,
    selectUrlsByUnicodeRange,
    selectFontFaceWarmUrl: selectFontFaceWarmUrl,
    sortFontFaceUrlsForConfig: sortFontFaceUrlsForConfig,
};

if (typeof globalThis !== 'undefined') {
    globalThis.AFFOFontFaceUtils = AFFOFontFaceUtils;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = AFFOFontFaceUtils;
}
