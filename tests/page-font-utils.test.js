const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const {
    buildAdobeDynamicFontFaceRule,
    buildCapturedFontFaceRules,
    buildFontBinaryAxisDefinition,
    buildFontFaceAxisDefinition,
    cleanFontFamilyName,
    detectFontBinaryFormat,
    extractMatchingFontFaceRules,
    extractRemoteFontUrls,
    extractStylesheetImportUrls,
    normalizeFontFamilyName,
    rankStylesheetUrls,
    replaceFontFaceUrl,
    mergeAxisDefinitions,
    selectBestFontFaceRule,
} = require('../src/page-font-utils.js');

function writeFixed(buffer, offset, value) {
    buffer.writeInt32BE(Math.round(value * 65536), offset);
}

function buildTestFvarTable() {
    const table = Buffer.alloc(56);
    table.writeUInt16BE(1, 0);
    table.writeUInt16BE(0, 2);
    table.writeUInt16BE(16, 4);
    table.writeUInt16BE(2, 6);
    table.writeUInt16BE(2, 8);
    table.writeUInt16BE(20, 10);
    table.writeUInt16BE(0, 12);
    table.writeUInt16BE(0, 14);

    table.write('wght', 16, 'ascii');
    writeFixed(table, 20, 100);
    writeFixed(table, 24, 300);
    writeFixed(table, 28, 1000);

    table.write('opsz', 36, 'ascii');
    writeFixed(table, 40, 9);
    writeFixed(table, 44, 100);
    writeFixed(table, 48, 100);
    return table;
}

function buildTestSfnt() {
    const fvar = buildTestFvarTable();
    const font = Buffer.alloc(28 + fvar.length);
    font.writeUInt32BE(0x00010000, 0);
    font.writeUInt16BE(1, 4);
    font.write('fvar', 12, 'ascii');
    font.writeUInt32BE(28, 20);
    font.writeUInt32BE(fvar.length, 24);
    fvar.copy(font, 28);
    return font;
}

function buildTestWoff2() {
    const fvar = buildTestFvarTable();
    const compressed = zlib.brotliCompressSync(fvar);
    const font = Buffer.alloc(50 + compressed.length);
    font.write('wOF2', 0, 'ascii');
    font.writeUInt32BE(0x00010000, 4);
    font.writeUInt32BE(font.length, 8);
    font.writeUInt16BE(1, 12);
    font.writeUInt32BE(28 + fvar.length, 16);
    font.writeUInt32BE(compressed.length, 20);
    font[48] = 47; // Known fvar tag, null transform.
    font[49] = fvar.length;
    compressed.copy(font, 50);
    return font;
}

function buildTestWoff() {
    const fvar = buildTestFvarTable();
    const compressed = zlib.deflateSync(fvar);
    const font = Buffer.alloc(64 + compressed.length);
    font.write('wOFF', 0, 'ascii');
    font.writeUInt32BE(0x00010000, 4);
    font.writeUInt32BE(font.length, 8);
    font.writeUInt16BE(1, 12);
    font.write('fvar', 44, 'ascii');
    font.writeUInt32BE(64, 48);
    font.writeUInt32BE(compressed.length, 52);
    font.writeUInt32BE(fvar.length, 56);
    compressed.copy(font, 64);
    return font;
}

describe('page-font-utils', () => {
    it('normalizes quoted family names', () => {
        assert.equal(cleanFontFamilyName('"YahooSans VF"'), 'YahooSans VF');
        assert.equal(normalizeFontFamilyName('"YahooSans VF"'), 'yahoosans vf');
        assert.equal(normalizeFontFamilyName("'YahooSans VF'"), 'yahoosans vf');
    });

    it('extracts matching nested font-face blocks and resolves relative URLs', () => {
        const css = `
            @supports (font-variation-settings: normal) {
                @font-face {
                    font-family: 'YahooSans VF';
                    src: url('../fonts/YahooSans-VF-Web.woff2') format('woff2');
                    font-weight: 200 900;
                }
            }
            @font-face { font-family: Other; src: url(other.woff2); }
        `;
        const rules = extractMatchingFontFaceRules(
            css,
            'YahooSans VF',
            'https://s.yimg.com/cv/apiv2/sports/css/yahooSans.css'
        );

        assert.equal(rules.length, 1);
        assert.match(rules[0], /font-weight:\s*200 900/);
        assert.match(rules[0], /https:\/\/s\.yimg\.com\/cv\/apiv2\/sports\/fonts\/YahooSans-VF-Web\.woff2/);
    });

    it('prioritizes likely font stylesheets', () => {
        const ranked = rankStylesheetUrls([
            'https://example.com/app.css',
            'https://cdn.example.com/fonts/yahooSans.css',
            'https://example.com/theme.css',
        ], 'YahooSans VF');

        assert.equal(ranked[0], 'https://cdn.example.com/fonts/yahooSans.css');
    });

    it('builds a font-face rule for a matching Adobe dynamic font resource', () => {
        const resourceUrl = 'https://use.typekit.net/pf/tk/jyts/n5/m?unicode=abc&token=secret';
        const rule = buildAdobeDynamicFontFaceRule('jyts-n5', [
            'https://use.typekit.net/pf/tk/jyts/n4/m?unicode=abc',
            resourceUrl
        ]);

        assert.match(rule, /font-family: "jyts-n5"/);
        assert.match(rule, /font-weight: 500/);
        assert.match(rule, /font-style: normal/);
        assert.ok(rule.includes(resourceUrl));
    });

    it('rejects unrelated dynamic resource URLs', () => {
        assert.equal(
            buildAdobeDynamicFontFaceRule('jyts-n5', [
                'https://example.com/pf/tk/jyts/n5/m',
                'https://use.typekit.net/pf/tk/other/n5/m'
            ]),
            ''
        );
        assert.equal(
            buildAdobeDynamicFontFaceRule('Macha', [
                'https://use.typekit.net/pf/tk/jyts/n5/m'
            ]),
            ''
        );
    });

    it('builds reusable rules from matching captured FontFace constructor calls', () => {
        const rules = buildCapturedFontFaceRules('IvarText', [{
            family: 'IvarText',
            source: 'url("../fonts/IvarText-Regular.woff2") format("woff2")',
            baseUrl: 'https://partners.example.com/css/page.css',
            descriptors: {
                weight: '400',
                style: 'normal',
                stretch: 'normal',
                display: 'swap'
            }
        }, {
            family: 'Other Font',
            source: 'url("other.woff2")'
        }]);

        assert.equal(rules.length, 1);
        assert.match(rules[0], /font-family: "IvarText"/);
        assert.match(rules[0], /https:\/\/partners\.example\.com\/fonts\/IvarText-Regular\.woff2/);
        assert.match(rules[0], /font-weight: 400/);
        assert.match(rules[0], /font-display: swap/);
    });

    it('drops unsafe captured FontFace descriptors', () => {
        const rules = buildCapturedFontFaceRules('Safe Font', [{
            family: 'Safe Font',
            source: 'local("Arial")',
            descriptors: {
                weight: '400; color: red',
                style: 'normal',
                unicodeRange: 'U+0000-00FF; src: url(evil)'
            }
        }]);

        assert.equal(rules.length, 1);
        assert.doesNotMatch(rules[0], /color|evil/);
        assert.match(rules[0], /font-style: normal/);
    });

    it('extracts and resolves imported stylesheet URLs', () => {
        const imports = extractStylesheetImportUrls(`
            @import url("fonts/type.css") screen;
            @import 'https://fonts.googleapis.com/css2?family=Libre+Caslon+Text';
            @import url(fonts/type.css);
        `, 'https://example.com/css/theme.css');

        assert.deepEqual(imports, [
            'https://example.com/css/fonts/type.css',
            'https://fonts.googleapis.com/css2?family=Libre+Caslon+Text'
        ]);
    });

    it('selects the rule matching detected style and weight', () => {
        const rules = [
            '@font-face { font-family: Test; src: url(regular.woff2); font-weight: 400; }',
            '@font-face { font-family: Test; src: url(variable.woff2); font-weight: 600 900; }',
            '@font-face { font-family: Test; src: url(italic.woff2); font-weight: 400; font-style: italic; }',
        ];

        assert.match(selectBestFontFaceRule(rules, 700, 'normal'), /variable\.woff2/);
        assert.match(selectBestFontFaceRule(rules, 400, 'italic'), /italic\.woff2/);
    });

    it('prefers the matching Basic Latin subset', () => {
        const rules = [
            '@font-face { font-family: Test; src: url(latin-ext.woff2); font-weight: 400; unicode-range: U+0100-02FF; }',
            '@font-face { font-family: Test; src: url(latin.woff2); font-weight: 400; unicode-range: U+0000-00FF; }',
        ];

        assert.match(selectBestFontFaceRule(rules, 400, 'normal'), /url\(latin\.woff2\)/);
    });

    it('derives only variable axes proven by font-face descriptor ranges', () => {
        const definition = buildFontFaceAxisDefinition(
            '@font-face { font-family: Test; font-weight: 200 900; font-stretch: 75% 125%; font-style: oblique -12deg 0deg; }'
        );

        assert.deepEqual(definition, {
            axes: ['wght', 'wdth', 'slnt'],
            defaults: { wght: 400, wdth: 100, slnt: 0 },
            ranges: { wght: [200, 900], wdth: [75, 125], slnt: [0, 12] }
        });
    });

    it('does not expose a static font-face weight as a variable axis', () => {
        assert.deepEqual(
            buildFontFaceAxisDefinition('@font-face { font-weight: 500; }'),
            { axes: [], defaults: {}, ranges: {} }
        );
    });

    it('reads variable axes from an uncompressed OpenType fvar table', async () => {
        assert.deepEqual(
            await buildFontBinaryAxisDefinition(buildTestSfnt()),
            {
                axes: ['wght', 'opsz'],
                defaults: { wght: 300, opsz: 100 },
                ranges: { wght: [100, 1000], opsz: [9, 100] }
            }
        );
    });

    it('reads variable axes from a WOFF2 fvar table', async () => {
        assert.deepEqual(
            await buildFontBinaryAxisDefinition(buildTestWoff2(), {
                decompressBrotli(compressed) {
                    return zlib.brotliDecompressSync(compressed);
                }
            }),
            {
                axes: ['wght', 'opsz'],
                defaults: { wght: 300, opsz: 100 },
                ranges: { wght: [100, 1000], opsz: [9, 100] }
            }
        );
    });

    it('reads variable axes from a WOFF fvar table', async () => {
        assert.deepEqual(
            await buildFontBinaryAxisDefinition(buildTestWoff(), {
                decompressDeflate(compressed) {
                    return zlib.inflateSync(compressed);
                }
            }),
            {
                axes: ['wght', 'opsz'],
                defaults: { wght: 300, opsz: 100 },
                ranges: { wght: [100, 1000], opsz: [9, 100] }
            }
        );
    });

    it('detects WOFF2, WOFF, TTF, and OTF binaries by signature', () => {
        assert.equal(detectFontBinaryFormat(buildTestWoff2()), 'woff2');
        assert.equal(detectFontBinaryFormat(buildTestWoff()), 'woff');
        assert.equal(detectFontBinaryFormat(buildTestSfnt()), 'ttf');
        assert.equal(detectFontBinaryFormat(Buffer.from('OTTO')), 'otf');
    });

    it('prefers binary axis metadata while retaining descriptor-only axes', () => {
        assert.deepEqual(
            mergeAxisDefinitions(
                {
                    axes: ['wght', 'opsz'],
                    defaults: { wght: 300, opsz: 100 },
                    ranges: { wght: [100, 1000], opsz: [9, 100] }
                },
                {
                    axes: ['wght', 'wdth'],
                    defaults: { wght: 400, wdth: 100 },
                    ranges: { wght: [200, 900], wdth: [75, 125] }
                }
            ),
            {
                axes: ['wght', 'opsz', 'wdth'],
                defaults: { wght: 300, opsz: 100, wdth: 100 },
                ranges: { wght: [100, 1000], opsz: [9, 100], wdth: [75, 125] }
            }
        );
    });

    it('extracts and replaces a remote font URL', () => {
        const rule = '@font-face { src: local("Test"), url("https://cdn.example.com/test.woff2") format("woff2"); }';
        const urls = extractRemoteFontUrls(rule);
        const replaced = replaceFontFaceUrl(rule, urls[0], 'data:font/woff2;base64,AAAA');

        assert.deepEqual(urls, ['https://cdn.example.com/test.woff2']);
        assert.ok(replaced.includes('url("data:font/woff2;base64,AAAA")'));
    });

    it('extracts only supported remote font sources in declaration order', () => {
        const rule = `@font-face { src:
            url("test.eot") format("embedded-opentype"),
            url("https://cdn.example.com/test.woff") format("woff"),
            url("https://cdn.example.com/test.ttf") format("truetype"),
            url("https://cdn.example.com/test.otf") format("opentype"),
            url("https://cdn.example.com/test.svg") format("svg"); }`;
        assert.deepEqual(extractRemoteFontUrls(rule), [
            'https://cdn.example.com/test.woff',
            'https://cdn.example.com/test.ttf',
            'https://cdn.example.com/test.otf',
        ]);
    });
});

describe('named instances and local collections', () => {
    const { buildNamedTestFont } = require('./variable-font-fixture');
    const { readLocalFaces } = require('../src/page-font-utils');
    const expected = [{ name: 'Display Bold', coordinates: { wght: 700, opsz: 72 } }];

    it('resolves Unicode instance names and family names in collections', async () => {
        const sfnt = Buffer.from(buildNamedTestFont());
        const collection = Buffer.alloc(16 + sfnt.length);
        collection.write('ttcf');
        collection.writeUInt32BE(0x10000, 4);
        collection.writeUInt32BE(1, 8);
        collection.writeUInt32BE(16, 12);
        sfnt.copy(collection, 16);
        for (const offset of [20, 36]) collection.writeUInt32BE(sfnt.readUInt32BE(offset) + 16, offset + 16);
        const [face] = await readLocalFaces(collection);
        assert.equal(face.family, 'Named VF');
        assert.deepEqual(face.instances, expected);
    });

    it('decodes both WOFF2 tables with the packaged decoder and enforces the output bound', async () => {
        require('../src/vendor/brotli/decode');
        const sfnt = Buffer.from(buildNamedTestFont());
        const tables = sfnt.subarray(44);
        const compressed = zlib.brotliCompressSync(tables);
        const font = Buffer.alloc(52 + compressed.length);
        font.write('wOF2');
        font.writeUInt32BE(0x10000, 4);
        font.writeUInt32BE(font.length, 8);
        font.writeUInt16BE(2, 12);
        font.writeUInt32BE(sfnt.length, 16);
        font.writeUInt32BE(compressed.length, 20);
        font.set([47, 68, 5, tables.length - 68], 48);
        compressed.copy(font, 52);
        const result = await buildFontBinaryAxisDefinition(font, { decompressBrotli: globalThis.AFFOBrotliDecode });
        assert.deepEqual(result.instances, expected);
        assert.throws(() => globalThis.AFFOBrotliDecode(compressed, 5), /exceeds/);
    });

    it('retains valid axes when instance records are truncated', async () => {
        const font = Buffer.from(buildNamedTestFont());
        font.writeUInt16BE(500, 56);
        const result = await buildFontBinaryAxisDefinition(font);
        assert.deepEqual(result.axes, ['wght', 'opsz']);
        assert.equal(result.instances, undefined);
    });
});

describe('embedded directory inspection', () => {
    const { inspectEmbeddedFont, hasVerifiedAxes } = require('../src/page-font-utils');
    const decode = text => Uint8Array.from(Buffer.from(text, 'base64')).buffer;

    it('reads only a prefix for static WOFF2, WOFF, TTF and OTF files', () => {
        for (const type of ['wOF2', 'wOFF', 'OTTO', '\x00\x01\x00\x00']) {
            const font = Buffer.alloc(128 * 1024);
            font.write(type, 'binary');
            if (type.startsWith('w')) {
                font.writeUInt32BE(font.length, 8);
                font.writeUInt16BE(1, 12);
                if (type === 'wOF2') {
                    font.writeUInt32BE(4, 20);
                    font.set([1, 4], 48);
                } else {
                    font.write('head', 44);
                    font.writeUInt32BE(64, 48);
                    font.writeUInt32BE(4, 52);
                    font.writeUInt32BE(4, 56);
                }
            } else {
                font.writeUInt16BE(1, 4);
                font.write('head', 12);
                font.writeUInt32BE(28, 20);
                font.writeUInt32BE(4, 24);
            }
            const encoded = font.toString('base64');
            const result = inspectEmbeddedFont(encoded, text => {
                assert.ok(text.length <= 100, type + ' decoded the payload');
                return decode(text);
            });
            assert.ok(hasVerifiedAxes(result.fontDefinition));
            assert.deepEqual(result.fontDefinition.axes, []);
            assert.throws(() => inspectEmbeddedFont(encoded.slice(0, -7) + '!AAAAAA', decode));
        }
    });

    it('decodes complete variable files and rejects truncated directories and payloads', () => {
        for (const bytes of [buildTestWoff(), buildTestWoff2()]) {
            const encoded = bytes.toString('base64');
            const wrapped = encoded.slice(0, 8) + '\n' + encoded.slice(8).replace(/=+$/, '');
            assert.deepEqual(Buffer.from(inspectEmbeddedFont(wrapped, decode).data), bytes);
            assert.throws(() => inspectEmbeddedFont(encoded.slice(0, -4), decode));
            assert.throws(() => inspectEmbeddedFont(encoded.slice(0, 16), decode));
        }
    });

    it('bounds the packaged decoder at exact output sizes including chunk boundaries', () => {
        require('../src/vendor/brotli/decode');
        for (const size of [16383, 16384, 16385, 229384]) {
            const data = Buffer.alloc(size, 42);
            const compressed = zlib.brotliCompressSync(data);
            const result = globalThis.AFFOBrotliDecode(compressed, size);
            assert.deepEqual(Buffer.from(result), data);
            assert.throws(() => globalThis.AFFOBrotliDecode(compressed, size - 1), /exceeds/);
        }
    });
});

it('extracts split WOFF2 tables across ring wraps, validates the tail and isolates reused scratch', async () => {
    require('../src/vendor/brotli/decode');
    const { buildNamedWoff2 } = require('./variable-font-fixture');
    const font = buildNamedWoff2();
    const compressed = font.subarray(59);
    const tables = zlib.brotliDecompressSync(compressed);
    const chunks = [];
    globalThis.AFFOBrotliDecode(compressed, tables.length, chunk => chunks.push(Buffer.from(chunk)));
    assert.ok(chunks.length > 2);
    assert.deepEqual(Buffer.concat(chunks), tables);
    const def = await buildFontBinaryAxisDefinition(font);
    assert.equal(def.instances[0].name, 'Display Bold');
    assert.deepEqual(def.ranges.opsz, [9, 100]);
    for (const delta of [-1, 1]) {
        const malformed = Buffer.from(font);
        malformed[58] += delta;
        assert.deepEqual((await buildFontBinaryAxisDefinition(malformed)).axes, []);
        assert.deepEqual(await buildFontBinaryAxisDefinition(font), def);
    }
    const other = zlib.brotliCompressSync(Buffer.alloc(4096, 9));
    const replay = [];
    globalThis.AFFOBrotliDecode(compressed, tables.length, chunk => {
        globalThis.AFFOBrotliDecode(other, 4096);
        replay.push(Buffer.from(chunk));
    });
    assert.deepEqual(Buffer.concat(replay), tables);
});
