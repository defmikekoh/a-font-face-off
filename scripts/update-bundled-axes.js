// Rebuild after editing bundled font CSS or updating its upstream binaries.
const { createHash } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { brotliDecompressSync } = require('node:zlib');
const { splitFamilies } = require('../src/font-catalog');
const fonts = require('../src/page-font-utils');

const src = path.join(__dirname, '..', 'src');
const hash = value => createHash('sha256').update(value).digest('hex');

async function readBinary(url) {
    if (process.env.AFFO_FONT_DIR) return readFile(path.join(process.env.AFFO_FONT_DIR, hash(url)));
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} fetching ${url}`);
    return new Uint8Array(await response.arrayBuffer());
}

async function main() {
    const families = new Map();
    for (const file of ['custom-fonts-starter.css', 'sil-fonts.css']) {
        for (const [name, rules] of splitFamilies(await readFile(path.join(src, file), 'utf8'))) {
            families.set(name, rules);
        }
    }
    const output = {};
    for (const [name, rules] of families) {
        const faces = [];
        const preferred = fonts.selectBestFontFaceRule(rules, 400, 'normal');
        const ordered = [...rules].sort((a, b) => Number(b === preferred) - Number(a === preferred));
        for (const rule of ordered) {
            const urls = fonts.extractRemoteFontUrls(rule);
            if (urls.length !== 1) throw new Error('Expected a single source for ' + name);
            const data = await readBinary(urls[0]);
            const binary = await fonts.buildFontBinaryAxisDefinition(data, {
                decompressBrotli: bytes => brotliDecompressSync(bytes)
            });
            if (!fonts.hasVerifiedAxes(binary)) throw new Error('Unreadable font ' + urls[0]);
            const face = fonts.mergeAxisDefinitions(binary, fonts.buildFontFaceAxisDefinition(rule));
            if (face.instances && /font-style:\s*italic/i.test(rule)) {
                face.instances = face.instances.map(instance => ({ ...instance, fontStyle: 'italic' }));
            }
            faces.push(face);
        }
        output[name] = { hash: hash(rules.join('\n')), files: faces.length, metadata: fonts.combineFaces(faces) };
        console.log(name, faces.length, output[name].metadata.axes);
    }
    await writeFile(path.join(src, 'data', 'bundled-axes.json'), JSON.stringify(output, null, 2) + '\n');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
