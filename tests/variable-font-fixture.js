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
