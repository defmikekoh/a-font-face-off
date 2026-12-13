// Minimal sfnt with a two-axis fvar table for parser and file-import tests.
function buildVariableTestFont() {
    const fvar = Buffer.alloc(56);
    fvar.writeUInt16BE(1, 0);
    fvar.writeUInt16BE(16, 4);
    fvar.writeUInt16BE(2, 6);
    fvar.writeUInt16BE(2, 8);
    fvar.writeUInt16BE(20, 10);
    fvar.write('wght', 16, 'ascii');
    fvar.writeInt32BE(100 * 65536, 20);
    fvar.writeInt32BE(300 * 65536, 24);
    fvar.writeInt32BE(1000 * 65536, 28);
    fvar.write('opsz', 36, 'ascii');
    fvar.writeInt32BE(9 * 65536, 40);
    fvar.writeInt32BE(100 * 65536, 44);
    fvar.writeInt32BE(100 * 65536, 48);

    const font = Buffer.alloc(28 + fvar.length);
    font.writeUInt32BE(0x00010000, 0);
    font.writeUInt16BE(1, 4);
    font.write('fvar', 12, 'ascii');
    font.writeUInt32BE(28, 20);
    font.writeUInt32BE(fvar.length, 24);
    fvar.copy(font, 28);
    return font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength);
}

module.exports = { buildVariableTestFont };

function buildNamedTestFont() {
    const family = Buffer.from('Named VF', 'utf16le').swap16();
    const instance = Buffer.from('Display Bold', 'utf16le').swap16();
    const names = Buffer.alloc(30 + family.length + instance.length);
    names.writeUInt16BE(2, 2);
    names.writeUInt16BE(30, 4);
    for (const [index, id, size, offset] of [[0, 16, family.length, 0], [1, 256, instance.length, family.length]]) {
        [3, 1, 0x409, id, size, offset].forEach((value, k) => names.writeUInt16BE(value, 6 + index * 12 + k * 2));
    }
    family.copy(names, 30);
    instance.copy(names, 30 + family.length);
    const font = Buffer.alloc(112 + names.length);
    Buffer.from(buildVariableTestFont()).copy(font, 0, 0, 28);
    font.writeUInt16BE(2, 4);
    font.writeUInt32BE(44, 20);
    font.writeUInt32BE(68, 24);
    font.write('name', 28);
    font.writeUInt32BE(112, 36);
    font.writeUInt32BE(names.length, 40);
    Buffer.from(buildVariableTestFont()).copy(font, 44, 28);
    font.writeUInt16BE(1, 56);
    font.writeUInt16BE(12, 58);
    font.writeUInt16BE(256, 100);
    font.writeInt32BE(700 * 65536, 104);
    font.writeInt32BE(72 * 65536, 108);
    names.copy(font, 112);
    return font.buffer.slice(font.byteOffset, font.byteOffset + font.length);
}

module.exports.buildNamedTestFont = buildNamedTestFont;

// Force fvar across a 16 KiB decoder window and place name after an
// unrelated 128 KiB table. Both tables must survive selective extraction.
module.exports.buildNamedWoff2 = function buildNamedWoff2() {
    const zlib = require('node:zlib');
    const sfnt = Buffer.from(buildNamedTestFont());
    const tables = Buffer.concat([Buffer.alloc(16380), sfnt.subarray(44, 112),
        Buffer.alloc(131072, 42), sfnt.subarray(112)]);
    const compressed = zlib.brotliCompressSync(tables, {
        params: { [zlib.constants.BROTLI_PARAM_LGWIN]: 14 }
    });
    const directory = Buffer.from([0, 0xff, 0x7c, 47, 68, 48, 0x88, 0x80, 0, 5, sfnt.length - 112]);
    const header = Buffer.alloc(48);
    header.write('wOF2');
    header.writeUInt32BE(0x10000, 4);
    header.writeUInt32BE(header.length + directory.length + compressed.length, 8);
    header.writeUInt16BE(4, 12);
    header.writeUInt32BE(76 + tables.length, 16);
    header.writeUInt32BE(compressed.length, 20);
    return Buffer.concat([header, directory, compressed]);
};
