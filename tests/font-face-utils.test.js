const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
    extractFontFaceSources,
    selectCustomFaces, customRangeMatches,
    extractFontFaceSrcUrl,
    extractFontFaceEntries,
    getFontFormat,
    getFontMimeType,
    getDescriptorValue,
    classifyFontFaceUrlsByUnicodeRange,
    selectUrlsByUnicodeRange,
    selectFontFaceWarmUrl,
    sortFontFaceUrlsForConfig,
} = require('../src/font-face-utils.js');

describe('font-face-utils getDescriptorValue', () => {
    it('keeps data URL semicolons inside src descriptor', () => {
        const block = '@font-face { font-family: "AP"; src: url(data:font/woff2;base64,abcd); font-weight: 400; }';
        assert.equal(getDescriptorValue(block, 'src'), 'url(data:font/woff2;base64,abcd)');
    });

    it('keeps semicolons inside quoted URLs', () => {
        const block = '@font-face { src: url("https://example.com/font;v=1.woff2") format("woff2"); font-weight: 400; }';
        assert.equal(getDescriptorValue(block, 'src'), 'url("https://example.com/font;v=1.woff2") format("woff2")');
    });
});

describe('font-face-utils extractFontFaceSrcUrl', () => {
    it('extracts a direct url source', () => {
        const block = '@font-face { font-family: "A"; src: url("https://example.com/a.woff2") format("woff2"); }';
        assert.equal(extractFontFaceSrcUrl(block), 'https://example.com/a.woff2');
    });

    it('extracts a downloadable url after a local source', () => {
        const block = '@font-face { font-family: "Gibson"; src: local("Gibson"), url("https://db.onlinewebfonts.com/t/af83729ef342708b89deb4fbe42a865d.woff2") format("woff2"); }';
        assert.equal(extractFontFaceSrcUrl(block), 'https://db.onlinewebfonts.com/t/af83729ef342708b89deb4fbe42a865d.woff2');
    });

    it('extracts a downloadable url after multiple local sources and a trailing comma', () => {
        const block = '@font-face { font-family: "Gibson"; src: local("Gibson"), local("Gibson Regular"), url("https://example.com/gibson.woff2") format("woff2"),; font-weight: 400; }';
        assert.equal(extractFontFaceSrcUrl(block), 'https://example.com/gibson.woff2');
    });

    it('extracts single-quoted urls', () => {
        const block = "@font-face { src: local('A'), url('https://example.com/a.woff2') format('woff2'); }";
        assert.equal(extractFontFaceSrcUrl(block), 'https://example.com/a.woff2');
    });

    it('extracts data urls', () => {
        const block = '@font-face { src: url("data:font/woff2;base64,abcd"); }';
        assert.equal(extractFontFaceSrcUrl(block), 'data:font/woff2;base64,abcd');
    });

    it('returns empty string when src only has local sources', () => {
        const block = '@font-face { font-family: "A"; src: local("A"); }';
        assert.equal(extractFontFaceSrcUrl(block), '');
    });

    it('does not use urls outside the src descriptor', () => {
        const block = '@font-face { font-family: "A"; background: url("https://example.com/not-a-font.woff2"); }';
        assert.equal(extractFontFaceSrcUrl(block), '');
    });

    it('uses the final src descriptor and skips legacy EOT and SVG sources', () => {
        const block = `@font-face {
            src: url("font.eot");
            src: url("font.eot?#iefix") format("embedded-opentype"),
                 url("font.woff2") format("woff2"),
                 url("font.woff") format("woff"),
                 url("font.ttf") format("truetype"),
                 url("font.otf") format("opentype"),
                 url("font.svg#Test") format("svg");
        }`;

        assert.equal(extractFontFaceSrcUrl(block), 'font.woff2');
        assert.deepEqual(
            extractFontFaceSources(block).map(source => [source.format, source.supported]),
            [
                ['eot', false],
                ['woff2', true],
                ['woff', true],
                ['ttf', true],
                ['otf', true],
                ['svg', false],
            ]
        );
    });

    it('recognizes supported URL, format-hint, and data URL formats', () => {
        assert.equal(getFontFormat('https://example.com/font.WOFF?version=2'), 'woff');
        assert.equal(getFontFormat('https://example.com/download?id=1', 'truetype'), 'ttf');
        assert.equal(getFontFormat('data:font/otf;base64,T1RUTw=='), 'otf');
        assert.equal(getFontMimeType('ttf'), 'font/ttf');
        assert.equal(getFontMimeType('opentype'), 'font/otf');
    });
});

describe('font-face-utils Google FontFace selection', () => {
    const cssText = [
        '@font-face { font-family: "Test"; font-style: normal; font-weight: 700; src: url("https://fonts.gstatic.com/test-700-latin.woff2") format("woff2"); unicode-range: U+0000-00FF; }',
        '@font-face { font-family: "Test"; font-style: normal; font-weight: 900; src: url("https://fonts.gstatic.com/test-900-cyrillic.woff2") format("woff2"); unicode-range: U+0400-04FF; }',
        '@font-face { font-family: "Test"; font-style: normal; font-weight: 900; src: url("https://fonts.gstatic.com/test-900-latin.woff2") format("woff2"); unicode-range: U+0000-00FF; }',
        '@font-face { font-family: "Test"; font-style: italic; font-weight: 900; src: url("https://fonts.gstatic.com/test-900-italic-latin.woff2") format("woff2"); unicode-range: U+0000-00FF; }',
    ].join('\n');

    it('parses descriptors needed by background warming and content loading', () => {
        const entries = extractFontFaceEntries(cssText);
        assert.equal(entries.length, 4);
        assert.deepEqual(entries[0].weightInfo, { descriptor: '700', min: 700, max: 700 });
        assert.equal(entries[0].style, 'normal');
        assert.deepEqual(entries[0].ranges, [[0, 255]]);
    });

    it('parses WOFF, TTF, and OTF entries as loadable font faces', () => {
        const entries = extractFontFaceEntries([
            '@font-face { src: url(test.woff) format("woff"); }',
            '@font-face { src: url(test.ttf) format("truetype"); }',
            '@font-face { src: url(download?id=3) format("opentype"); }',
        ].join('\n'));
        assert.deepEqual(entries.map(entry => entry.format), ['woff', 'ttf', 'otf']);
    });

    it('warms the configured Latin weight before the supplemental bold face', () => {
        const selected = selectFontFaceWarmUrl(cssText, {
            fontWeight: 900,
            variableAxes: {},
        });
        assert.equal(selected.url, 'https://fonts.gstatic.com/test-900-latin.woff2');
        assert.equal(selected.weight, '900');
        assert.equal(selected.style, 'normal');
    });

    it('selects the configured italic face', () => {
        const selected = selectFontFaceWarmUrl(cssText, {
            fontWeight: 900,
            fontStyle: 'italic',
            variableAxes: {},
        });
        assert.equal(selected.url, 'https://fonts.gstatic.com/test-900-italic-latin.woff2');
        assert.equal(selected.style, 'italic');
    });

    it('sorts the configured weight before bold while preserving subset order', () => {
        const entries = extractFontFaceEntries(cssText);
        const urls = [
            'https://fonts.gstatic.com/test-700-latin.woff2',
            'https://fonts.gstatic.com/test-900-latin.woff2',
            'https://fonts.gstatic.com/test-900-cyrillic.woff2',
        ];
        assert.deepEqual(sortFontFaceUrlsForConfig(urls, entries, {
            fontWeight: 900,
            variableAxes: {},
        }), [
            'https://fonts.gstatic.com/test-900-latin.woff2',
            'https://fonts.gstatic.com/test-900-cyrillic.woff2',
            'https://fonts.gstatic.com/test-700-latin.woff2',
        ]);
    });
});

describe('Google font Unicode subsets', () => {
    // Opaque filenames and shared code points mirror Noto Sans CSS order.
    const css = [
        'U+0460-052F, U+20B4',
        'U+0400-045F',
        'U+0900-097F, U+200C-200D, U+20A8, U+20B9',
        'U+0370-03FF',
        'U+1EA0-1EF9, U+20AB',
        'U+0100-02BA, U+2020, U+20A0-20AB, U+20AD-20C4',
        'U+0000-00FF, U+2000-206F, U+20AC',
    ].map((range, i) => `@font-face { font-weight: 100 900; src: url(${i}.woff2); unicode-range: ${range}; }`).join('\n');
    const entries = extractFontFaceEntries(css);
    const urls = entries.map(entry => entry.url);
    const [cyrExt, cyr, devanagari, greek, vietnamese, latinExt, latin] = urls;
    const points = text => new Set(Array.from(text, char => char.codePointAt(0)));
    const select = (text, options) => selectUrlsByUnicodeRange(urls, entries, points(text), options);

    it('warms and prioritizes only Basic Latin despite shared symbols', () => {
        assert.equal(selectFontFaceWarmUrl(css, {}).url, latin);
        assert.deepEqual(classifyFontFaceUrlsByUnicodeRange(urls, entries), {
            latinUrls: [latin], latinExtUrls: [vietnamese, latinExt], otherUrls: [cyrExt, cyr, devanagari, greek],
        });
    });

    it('ignores joiners as script evidence on both initial and lazy scans', () => {
        assert.deepEqual(select('Hello 👩‍💻'), [latin]);
        assert.deepEqual(select('👩‍💻'), [latin]);
        assert.deepEqual(select('👩‍💻\u200C', { fallbackWhenNoMatch: false }), []);
    });

    it('preserves genuine script matches, including joined and non-joined Indic text', () => {
        assert.deepEqual(select('क्\u200Dष'), [devanagari]);
        assert.deepEqual(select('क्\u200Cष'), [devanagari]);
        assert.deepEqual(select('Привет'), [cyr]);
        assert.deepEqual(select('Αθήνα'), [greek]);
        assert.deepEqual(new Set(select('Hello Łódź Việt Αθήνα Привет नमस्ते 👩‍💻')),
            new Set([latin, latinExt, vietnamese, greek, cyr, devanagari]));
        assert.ok(select('₹').includes(devanagari));
    });

    it('uses one initial Latin face on a miss and permits later script matches', () => {
        for (const sample of ['🔥', '日本語', '']) {
            assert.deepEqual(select(sample), [latin]);
            assert.deepEqual(select(sample, { fallbackWhenNoMatch: false }), []);
        }
        const remaining = urls.filter(url => url !== latin);
        assert.deepEqual(selectUrlsByUnicodeRange(remaining, entries, points('हिन्दी'), {
            fallbackWhenNoMatch: false,
        }), [devanagari]);
    });

    it('selects the configured weight on a miss and preserves unrestricted faces', () => {
        const faces = extractFontFaceEntries([700, 400].map(weight =>
            `@font-face { font-weight: ${weight}; src: url(${weight}.woff2); unicode-range: U+0000-00FF; }`).join('\n'));
        const files = faces.map(face => face.url);
        assert.deepEqual(selectUrlsByUnicodeRange(files, faces, points('🔥')), ['400.woff2']);
        assert.deepEqual(selectUrlsByUnicodeRange(files, faces, points('🔥'), {
            fontConfig: { fontWeight: 700 },
        }), ['700.woff2']);
        assert.deepEqual(selectUrlsByUnicodeRange(files, faces.map(face => ({ ...face, ranges: [] })), points('A')), files);
    });

    it('keeps matching non-Latin subsets without a Latin face and respects the cap', () => {
        assert.deepEqual(selectUrlsByUnicodeRange([cyr, greek], entries, points('🔥')), [cyr]);
        assert.deepEqual(select('Ж Αθήνα', { maxUrls: 1 }), [greek]);
    });
});

describe('custom page face selection', () => {
    const face = (min, style = 'normal', max = min) => ({
        weightInfo: { min, max }, descriptors: { style }
    });

    it('keeps the selected style and all its variable subsets without adjacent static cuts', () => {
        const slices = [face(100, 'italic', 900), face(100, 'italic', 900)];
        const jobs = [face(400), ...slices, face(700)];
        assert.deepEqual(selectCustomFaces(jobs, 430, 'italic'), slices);
        assert.deepEqual(selectCustomFaces(jobs, 400, 'normal'), [jobs[0]]);
    });

    it('prefers 500 over 300 for missing regular, and heavier cuts for missing bold', () => {
        const jobs = [face(300), face(500), face(600), face(900)];
        assert.deepEqual(selectCustomFaces(jobs, 400, 'normal'), [jobs[1]]);
        assert.deepEqual(selectCustomFaces(jobs, 700, 'normal'), [jobs[3]]);
    });

    it('filters sampled code points and later text with the same Unicode ranges', () => {
        const [entry] = extractFontFaceEntries(`@font-face {
            src: url(a.woff2), url(b.ttf); unicode-range: U+0400-04FF, U+1F6??;
        }`, { includeSources: true });
        assert.deepEqual(entry.sources.map(source => source.url), ['a.woff2', 'b.ttf']);
        assert.equal(customRangeMatches(entry.ranges, new Set([65])), false);
        assert.equal(customRangeMatches(entry.ranges, new Set([0x410])), true);
        assert.equal(customRangeMatches(entry.ranges, 'A🚀'), true);
        assert.equal(customRangeMatches([], null), true);
    });
});
