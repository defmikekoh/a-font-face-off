/* page-font-utils.js — Pure helpers for one-shot page-font Face-off drafts.
 *
 * Loaded as a plain script in the background context and exported for Node tests.
 */
/* global module, require, DecompressionStream */
(function(root) {
  'use strict';

  var fontFaceUtils = root.AFFOFontFaceUtils;
  if (!fontFaceUtils && typeof module !== 'undefined' && module.exports) {
    fontFaceUtils = require('./font-face-utils.js');
  }

  function cleanFontFamilyName(value) {
    var text = String(value || '').trim();
    if ((text[0] === '"' && text[text.length - 1] === '"') ||
        (text[0] === "'" && text[text.length - 1] === "'")) {
      text = text.slice(1, -1);
    }
    return text.trim();
  }

  function normalizeFontFamilyName(value) {
    return cleanFontFamilyName(value).toLowerCase();
  }

  function extractFontFaceBlocks(cssText) {
    return String(cssText || '').match(/@font-face\s*{[\s\S]*?}/gi) || [];
  }

  function resolveFontFaceUrls(block, baseUrl) {
    if (!baseUrl) return block;
    return String(block || '').replace(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
      function(match, doubleQuoted, singleQuoted, unquoted) {
        var raw = String(doubleQuoted || singleQuoted || unquoted || '').trim();
        if (!raw || /^(?:data:|blob:|about:|#)/i.test(raw)) return match;
        try {
          return 'url("' + new URL(raw, baseUrl).href + '")';
        } catch (_) {
          return match;
        }
      }
    );
  }

  function extractMatchingFontFaceRules(cssText, fontName, baseUrl) {
    var target = normalizeFontFamilyName(fontName);
    if (!target) return [];

    return extractFontFaceBlocks(cssText).filter(function(block) {
      var family = fontFaceUtils.getDescriptorValue(block, 'font-family');
      return normalizeFontFamilyName(family) === target;
    }).map(function(block) {
      return resolveFontFaceUrls(block, baseUrl);
    });
  }

  function extractStylesheetImportUrls(cssText, baseUrl) {
    var urls = [];
    var seen = {};
    var importPattern = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')/gi;
    String(cssText || '').replace(
      importPattern,
      function(match, doubleQuotedUrl, singleQuotedUrl, unquotedUrl, doubleQuoted, singleQuoted) {
        var raw = String(doubleQuotedUrl || singleQuotedUrl || unquotedUrl || doubleQuoted || singleQuoted || '').trim();
        if (!raw) return match;
        try {
          var url = new URL(raw, baseUrl).href;
          if (/^https?:\/\//i.test(url) && !seen[url]) {
            seen[url] = true;
            urls.push(url);
          }
        } catch (_) { }
        return match;
      }
    );
    return urls;
  }

  function getFontWeightRange(block) {
    var descriptor = String(fontFaceUtils.getDescriptorValue(block, 'font-weight') || '400').trim().toLowerCase();
    if (descriptor === 'normal') return [400, 400];
    if (descriptor === 'bold') return [700, 700];
    var values = descriptor.match(/\d+(?:\.\d+)?/g);
    if (!values || values.length === 0) return [400, 400];
    var first = Number(values[0]);
    var second = values.length > 1 ? Number(values[1]) : first;
    return [Math.min(first, second), Math.max(first, second)];
  }

  function getDescriptorRange(block, descriptorName, unitPattern) {
    var descriptor = String(fontFaceUtils.getDescriptorValue(block, descriptorName) || '').trim().toLowerCase();
    var values = descriptor.match(unitPattern);
    if (!values || values.length < 2) return null;
    var first = Number(values[0].replace(/[^\d.-]/g, ''));
    var second = Number(values[1].replace(/[^\d.-]/g, ''));
    if (!Number.isFinite(first) || !Number.isFinite(second) || first === second) return null;
    return [Math.min(first, second), Math.max(first, second)];
  }

  function clamp(value, range) {
    return Math.max(range[0], Math.min(range[1], value));
  }

  var EMPTY_AXIS_DEFINITION = { axes: [], defaults: {}, ranges: {} };
  var MAX_FONT_TABLES = 4096;
  var MAX_WOFF2_DECOMPRESSED_SIZE = 64 * 1024 * 1024;
  var WOFF2_KNOWN_TAGS = [
    'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post',
    'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
    'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea',
    'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH',
    'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar',
    'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar',
    'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop',
    'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'
  ];

  function emptyAxisDefinition() {
    return {
      axes: EMPTY_AXIS_DEFINITION.axes.slice(),
      defaults: {},
      ranges: {}
    };
  }

  function toUint8Array(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    return new Uint8Array(0);
  }

  function requireBytes(bytes, offset, length) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        offset < 0 || length < 0 || offset + length > bytes.byteLength) {
      throw new Error('Font metadata extends beyond the available data');
    }
  }

  function readUint16(bytes, offset) {
    requireBytes(bytes, offset, 2);
    return (bytes[offset] << 8) | bytes[offset + 1];
  }

  function readUint32(bytes, offset) {
    requireBytes(bytes, offset, 4);
    return ((bytes[offset] * 0x1000000) +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3]) >>> 0;
  }

  function readFixed(bytes, offset) {
    var unsigned = readUint32(bytes, offset);
    var signed = unsigned >= 0x80000000 ? unsigned - 0x100000000 : unsigned;
    return signed / 65536;
  }

  function readTag(bytes, offset) {
    requireBytes(bytes, offset, 4);
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  }

  function readUIntBase128(bytes, cursor) {
    var value = 0;
    for (var i = 0; i < 5; i++) {
      requireBytes(bytes, cursor.offset, 1);
      var current = bytes[cursor.offset++];
      if (i === 0 && current === 0x80) throw new Error('Invalid UIntBase128 leading zero');
      if (value & 0xfe000000) throw new Error('UIntBase128 overflow');
      value = (value * 128) + (current & 0x7f);
      if ((current & 0x80) === 0) return value;
    }
    throw new Error('UIntBase128 exceeds five bytes');
  }

  // OpenType Unicode and Windows name records use UTF-16BE. Prefer English
  // when available and keep the first localized name otherwise.
  function readNames(table) {
    var names = new Map();
    if (!table || table.length < 6) return names;
    var count = readUint16(table, 2);
    var storage = readUint16(table, 4);
    if (6 + count * 12 > table.length) return names;
    for (var i = 0; i < count; i++) {
      var at = 6 + i * 12;
      var platform = readUint16(table, at);
      var language = readUint16(table, at + 4);
      var id = readUint16(table, at + 6);
      var size = readUint16(table, at + 8);
      var start = storage + readUint16(table, at + 10);
      if ((platform !== 0 && platform !== 3) || !size || size % 2 ||
          size > 2048 || start + size > table.length || (names.has(id) && language !== 0x409)) continue;
      var value = '';
      for (var j = start; j < start + size; j += 2) value += String.fromCharCode(readUint16(table, j));
      if (value.trim()) names.set(id, value.trim());
    }
    return names;
  }

  // Empty definitions also represent decode failures. Only a readable table
  // directory without fvar confirms a static face.
  var verifiedDefinitions = new WeakSet();

  function parseVariableTables(tables, includeFamily) {
    if (!tables.fvar) {
      var staticFace = emptyAxisDefinition();
      verifiedDefinitions.add(staticFace);
      return staticFace;
    }
    var names = readNames(tables.name);
    var definition = parseFvarTable(tables.fvar, 0, tables.fvar.length, names);
    if (definition.axes.length && definition.axes.length === readUint16(tables.fvar, 8)) {
      verifiedDefinitions.add(definition);
    }
    if (includeFamily) {
      definition.family = names.get(16) || names.get(1);
      if (definition.instances && /italic/i.test(names.get(17) || names.get(2) || '')) {
        definition.instances.forEach(item => { item.fontStyle = 'italic'; });
      }
    }
    return definition;
  }

  function parseFvarTable(bytes, tableOffset, tableLength, names) {
    requireBytes(bytes, tableOffset, tableLength);
    if (tableLength < 16 || readUint16(bytes, tableOffset) !== 1) {
      return emptyAxisDefinition();
    }

    var axesArrayOffset = readUint16(bytes, tableOffset + 4);
    var axisCount = readUint16(bytes, tableOffset + 8);
    var axisSize = readUint16(bytes, tableOffset + 10);
    if (axisCount === 0 || axisCount > 64 || axisSize < 20) return emptyAxisDefinition();

    var axesStart = tableOffset + axesArrayOffset;
    var axesLength = axisCount * axisSize;
    if (axesArrayOffset < 16 || axesLength > tableLength - axesArrayOffset) {
      throw new Error('Invalid fvar axis array');
    }

    var definition = emptyAxisDefinition();
    var seen = {};
    for (var i = 0; i < axisCount; i++) {
      var axisOffset = axesStart + (i * axisSize);
      var tag = readTag(bytes, axisOffset);
      var minimum = readFixed(bytes, axisOffset + 4);
      var defaultValue = readFixed(bytes, axisOffset + 8);
      var maximum = readFixed(bytes, axisOffset + 12);
      if (!/^[\x20-\x7e]{4}$/.test(tag) || seen[tag] ||
          !Number.isFinite(minimum) || !Number.isFinite(defaultValue) || !Number.isFinite(maximum) ||
          minimum >= maximum || defaultValue < minimum || defaultValue > maximum) {
        continue;
      }
      seen[tag] = true;
      definition.axes.push(tag);
      definition.ranges[tag] = [minimum, maximum];
      definition.defaults[tag] = defaultValue;
    }
    var count = readUint16(bytes, tableOffset + 12);
    var size = readUint16(bytes, tableOffset + 14);
    var start = axesStart + axesLength;
    if (axisCount === definition.axes.length && size >= 4 + axisCount * 4 &&
        start + count * size <= tableOffset + tableLength && count <= 4096) {
      for (var index = 0; index < count; index++) {
        var record = start + index * size;
        var name = names.get(readUint16(bytes, record));
        if (!name) continue;
        var coordinates = {};
        definition.axes.forEach(function(tag, axis) {
          coordinates[tag] = clamp(readFixed(bytes, record + 4 + axis * 4), definition.ranges[tag]);
        });
        if (!definition.instances) definition.instances = [];
        definition.instances.push({ name: name, coordinates: coordinates });
      }
    }
    return definition;
  }

  function parseSfntAxisDefinition(bytes, includeFamily, offset = 0) {
    if (bytes.byteLength < offset + 12) return emptyAxisDefinition();
    var signature = readTag(bytes, offset);
    if (signature !== '\x00\x01\x00\x00' && signature !== 'OTTO' &&
        signature !== 'true' && signature !== 'typ1') {
      return emptyAxisDefinition();
    }

    var numTables = readUint16(bytes, offset + 4);
    if (numTables === 0 || numTables > MAX_FONT_TABLES) return emptyAxisDefinition();
    var tables = {};
    requireBytes(bytes, offset + 12, numTables * 16);
    for (var i = 0; i < numTables; i++) {
      var recordOffset = offset + 12 + (i * 16);
      var tag = readTag(bytes, recordOffset);
      if (tag !== 'fvar' && tag !== 'name') continue;
      var tableOffset = readUint32(bytes, recordOffset + 8);
      var tableLength = readUint32(bytes, recordOffset + 12);
      requireBytes(bytes, tableOffset, tableLength);
      tables[tag] = bytes.subarray(tableOffset, tableOffset + tableLength);
    }
    return parseVariableTables(tables, includeFamily);
  }

  async function decompressWoffTable(compressedBytes, expectedLength, decompressDeflate) {
    var decompressed;
    if (typeof decompressDeflate === 'function') {
      decompressed = await decompressDeflate(compressedBytes, expectedLength);
    } else {
      if (typeof DecompressionStream !== 'function' ||
          typeof Blob !== 'function' || typeof Response !== 'function') {
        return new Uint8Array(0);
      }
      var stream;
      try {
        stream = new Blob([compressedBytes]).stream()
          .pipeThrough(new DecompressionStream('deflate'));
      } catch (_) {
        return new Uint8Array(0);
      }
      decompressed = await new Response(stream).arrayBuffer();
    }

    var bytes = toUint8Array(decompressed);
    if (bytes.byteLength !== expectedLength ||
        bytes.byteLength > MAX_WOFF2_DECOMPRESSED_SIZE) {
      throw new Error('Unexpected WOFF table size');
    }
    return bytes;
  }

  async function parseWoffAxisDefinition(bytes, decompressDeflate, includeFamily) {
    if (bytes.byteLength < 44 || readTag(bytes, 0) !== 'wOFF') {
      return emptyAxisDefinition();
    }
    var declaredLength = readUint32(bytes, 8);
    var numTables = readUint16(bytes, 12);
    if (declaredLength !== bytes.byteLength || numTables === 0 || numTables > MAX_FONT_TABLES) {
      throw new Error('Invalid WOFF header');
    }
    var tables = {};
    requireBytes(bytes, 44, numTables * 20);
    for (var i = 0; i < numTables; i++) {
      var recordOffset = 44 + (i * 20);
      var tag = readTag(bytes, recordOffset);
      if (tag !== 'fvar' && tag !== 'name') continue;
      var tableOffset = readUint32(bytes, recordOffset + 4);
      var compressedLength = readUint32(bytes, recordOffset + 8);
      var originalLength = readUint32(bytes, recordOffset + 12);
      requireBytes(bytes, tableOffset, compressedLength);
      if (originalLength > MAX_WOFF2_DECOMPRESSED_SIZE || compressedLength > originalLength) {
        throw new Error('Invalid WOFF table length');
      }
      if (compressedLength === originalLength) {
        tables[tag] = bytes.subarray(tableOffset, tableOffset + originalLength);
        continue;
      }
      var table = await decompressWoffTable(
        bytes.subarray(tableOffset, tableOffset + compressedLength),
        originalLength,
        decompressDeflate
      );
      tables[tag] = table;
    }
    return parseVariableTables(tables, includeFamily);
  }

  // WOFF2 compresses all tables together. Consume the entire stream for
  // validation, retaining only the ranges needed for axes and named instances.
  async function readWoff2Tables(compressedBytes, expectedLength, entries, decompressBrotli) {
    const tables = {};
    const ranges = entries.filter(entry =>
      (entry.tag === 'fvar' || entry.tag === 'name') && !entry.transformed);
    for (const entry of ranges) {
      if (tables[entry.tag]) throw new Error('Duplicate WOFF2 table');
      tables[entry.tag] = new Uint8Array(entry.length);
    }
    let offset = 0;
    function consume(chunk) {
      const end = offset + chunk.length;
      if (end > expectedLength) throw new Error('Brotli output exceeds WOFF2 size');
      for (const entry of ranges) {
        const start = Math.max(offset, entry.offset);
        const stop = Math.min(end, entry.offset + entry.length);
        if (start < stop) {
          tables[entry.tag].set(chunk.subarray(start - offset, stop - offset), start - entry.offset);
        }
      }
      offset = end;
    }

    if (typeof decompressBrotli === 'function') {
      consume(toUint8Array(await decompressBrotli(compressedBytes, expectedLength)));
    } else {
      let decoder;
      try { decoder = new DecompressionStream('brotli'); } catch (_) { /* Use packaged decoder. */ }
      if (decoder) {
        const stream = new Blob([compressedBytes]).stream().pipeThrough(decoder);
        const reader = stream.getReader();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            consume(value);
          }
        } catch (error) {
          await reader.cancel();
          throw error;
        } finally {
          reader.releaseLock();
        }
      } else {
        root.AFFOBrotliDecode(compressedBytes, expectedLength, consume);
      }
    }
    if (offset !== expectedLength) throw new Error('Unexpected WOFF2 decompressed size');
    return tables;
  }

  function readWoff2Directory(bytes, fileSize) {
    requireBytes(bytes, 0, 48);
    if (readUint32(bytes, 4) === 0x74746366) throw new Error('Unsupported WOFF2 collection');
    var declaredLength = readUint32(bytes, 8);
    var numTables = readUint16(bytes, 12);
    var totalCompressedSize = readUint32(bytes, 20);
    if (declaredLength !== fileSize ||
        numTables === 0 || numTables > MAX_FONT_TABLES ||
        totalCompressedSize === 0) {
      throw new Error('Invalid WOFF2 header');
    }

    var cursor = { offset: 48 };
    var entries = [];
    var decompressedLength = 0;
    for (var i = 0; i < numTables; i++) {
      requireBytes(bytes, cursor.offset, 1);
      var flags = bytes[cursor.offset++];
      var tagIndex = flags & 0x3f;
      var tag;
      if (tagIndex === 0x3f) {
        tag = readTag(bytes, cursor.offset);
        cursor.offset += 4;
      } else {
        tag = WOFF2_KNOWN_TAGS[tagIndex];
      }

      var originalLength = readUIntBase128(bytes, cursor);
      var transformVersion = flags >>> 6;
      var transformed = (tag === 'glyf' || tag === 'loca')
        ? transformVersion !== 3
        : transformVersion !== 0;
      var storedLength = transformed ? readUIntBase128(bytes, cursor) : originalLength;
      if (decompressedLength + storedLength > MAX_WOFF2_DECOMPRESSED_SIZE) {
        throw new Error('WOFF2 table data is too large');
      }
      entries.push({
        tag: tag,
        offset: decompressedLength,
        length: storedLength,
        transformed: transformed
      });
      decompressedLength += storedLength;
    }

    if (cursor.offset + totalCompressedSize > fileSize) throw new Error('Truncated WOFF2 data');
    return { entries, decompressedLength, totalCompressedSize, offset: cursor.offset };
  }

  async function parseWoff2AxisDefinition(bytes, decompressBrotli, includeFamily) {
    const { entries, decompressedLength, totalCompressedSize, offset } = readWoff2Directory(bytes, bytes.byteLength);
    var fvar = entries.find(entry => entry.tag === 'fvar');
    if (!fvar) return parseVariableTables({}, includeFamily);
    if (fvar.transformed) return emptyAxisDefinition();
    var compressedBytes = bytes.subarray(offset, offset + totalCompressedSize);
    const tables = await readWoff2Tables(compressedBytes, decompressedLength, entries, decompressBrotli);
    return parseVariableTables(tables, includeFamily);
  }

  // Read only whole base64 quartets. A WOFF2 directory entry needs at
  // most a flag, explicit tag and two five-byte UIntBase128 lengths.
  function inspectEmbeddedFont(payload, decode) {
    const text = payload.replace(/[\t\n\f\r ]+/g, '');
    const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
    const digits = text.length - padding;
    if (digits % 4 === 1 || (padding && text.length % 4) ||
        /[^A-Za-z0-9+/]/.test(text.slice(0, digits))) throw new Error('Invalid base64 font');
    const size = Math.floor(digits * 3 / 4);
    const prefix = length => new Uint8Array(decode(text.slice(0, Math.ceil(length / 3) * 4)));
    const header = prefix(48);
    const signature = readTag(header, 0);
    const woff = signature === 'wOFF';
    const woff2 = signature === 'wOF2';
    if (!woff && !woff2 && !['\x00\x01\x00\x00', 'OTTO', 'true', 'typ1'].includes(signature)) {
      throw new Error('Unknown embedded font format');
    }
    const count = readUint16(header, woff || woff2 ? 12 : 4);
    if (!count || count > MAX_FONT_TABLES) throw new Error('Invalid font table count');
    let variable = false;
    if (woff2) {
      const directory = readWoff2Directory(prefix(48 + 15 * count), size);
      variable = directory.entries.some(entry => entry.tag === 'fvar');
    } else {
      if (woff && readUint32(header, 8) !== size) throw new Error('Invalid WOFF length');
      const start = woff ? 44 : 12;
      const stride = woff ? 20 : 16;
      const end = start + stride * count;
      const directory = prefix(end);
      requireBytes(directory, 0, end);
      for (let pos = start; pos < end; pos += stride) {
        const offset = readUint32(directory, pos + (woff ? 4 : 8));
        const length = readUint32(directory, pos + (woff ? 8 : 12));
        if (offset + length > size) throw new Error('Truncated font table');
        if (readTag(directory, pos) === 'fvar') variable = true;
      }
    }
    return variable ? { data: decode(text) } : { fontDefinition: parseVariableTables({}, false) };
  }

  async function buildFontBinaryAxisDefinition(fontData, options) {
    var bytes = toUint8Array(fontData);
    if (bytes.byteLength < 4) return emptyAxisDefinition();
    try {
      if (readTag(bytes, 0) === 'wOF2') {
        return await parseWoff2AxisDefinition(
          bytes,
          options && options.decompressBrotli, options && options.includeFamily
        );
      }
      if (readTag(bytes, 0) === 'wOFF') {
        return await parseWoffAxisDefinition(
          bytes,
          options && options.decompressDeflate, options && options.includeFamily
        );
      }
      return parseSfntAxisDefinition(bytes, options && options.includeFamily);
    } catch (_) {
      return emptyAxisDefinition();
    }
  }

  async function readLocalFaces(data) {
    const bytes = toUint8Array(data);
    if (bytes.length < 12) return [];
    if (readTag(bytes, 0) !== 'ttcf') {
      return [await buildFontBinaryAxisDefinition(bytes, { includeFamily: true })];
    }
    // Collection table offsets are relative to the whole file.
    const count = readUint32(bytes, 8);
    if (count > MAX_FONT_TABLES) return [];
    requireBytes(bytes, 12, count * 4);
    const offsets = new Set();
    for (let i = 0; i < count; i++) offsets.add(readUint32(bytes, 12 + 4 * i));
    return Array.from(offsets, offset => parseSfntAxisDefinition(bytes, true, offset));
  }

  function mergeAxisDefinitions(primary, fallback) {
    var definition = emptyAxisDefinition();
    [primary, fallback].forEach(function(source) {
      if (!source || !Array.isArray(source.axes)) return;
      source.axes.forEach(function(axis) {
        var range = source.ranges && source.ranges[axis];
        var defaultValue = Number(source.defaults && source.defaults[axis]);
        if (definition.axes.indexOf(axis) !== -1 ||
            !Array.isArray(range) || range.length !== 2 ||
            !Number.isFinite(Number(range[0])) || !Number.isFinite(Number(range[1])) ||
            Number(range[0]) >= Number(range[1]) ||
            !Number.isFinite(defaultValue)) {
          return;
        }
        definition.axes.push(axis);
        definition.ranges[axis] = [Number(range[0]), Number(range[1])];
        definition.defaults[axis] = clamp(defaultValue, definition.ranges[axis]);
      });
    });
    if (primary && primary.instances) definition.instances = primary.instances;
    return definition;
  }

  // A family's controls span the union of all faces. Keep defaults from
  // the preferred face and deduplicate repeated language subsets.
  function combineFaces(faces) {
    var result = emptyAxisDefinition();
    var seen = new Set();
    for (var face of faces) {
      for (var tag of face.axes) {
        var range = face.ranges[tag];
        if (!result.ranges[tag]) {
          result.axes.push(tag);
          result.ranges[tag] = range.slice();
          result.defaults[tag] = face.defaults[tag];
        } else {
          var prior = result.ranges[tag];
          result.ranges[tag] = [Math.min(prior[0], range[0]), Math.max(prior[1], range[1])];
        }
      }
      for (var instance of face.instances || []) {
        var key = JSON.stringify(instance);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!result.instances) result.instances = [];
        result.instances.push(instance);
      }
    }
    return result;
  }

  function buildFontFaceAxisDefinition(block) {
    var axes = [];
    var defaults = {};
    var ranges = {};

    function addAxis(axis, range, fallback) {
      if (!Array.isArray(range) || range.length !== 2 || range[0] === range[1]) return;
      axes.push(axis);
      ranges[axis] = range;
      defaults[axis] = clamp(fallback, range);
    }

    var weightRange = getFontWeightRange(block);
    addAxis('wght', weightRange, 400);
    addAxis('wdth', getDescriptorRange(block, 'font-stretch', /-?\d+(?:\.\d+)?%/g), 100);
    var cssSlantRange = getDescriptorRange(block, 'font-style', /-?\d+(?:\.\d+)?deg/g);
    // Convert the descriptor's CSS angles to an ascending OpenType slnt range.
    addAxis('slnt', cssSlantRange && cssSlantRange.map(function (value) {
      return value === 0 ? 0 : -value;
    }).reverse(), 0);

    return { axes: axes, defaults: defaults, ranges: ranges };
  }

  function selectBestFontFaceRule(rules, fontWeight, fontStyle) {
    var targetWeight = Number.isFinite(Number(fontWeight)) ? Number(fontWeight) : 400;
    var targetStyle = fontStyle === 'italic' ? 'italic' : 'normal';
    var candidates = Array.isArray(rules) ? rules : [];
    if (candidates.length === 0) return '';

    return candidates.map(function(rule, index) {
      var style = String(fontFaceUtils.getDescriptorValue(rule, 'font-style') || 'normal').trim().toLowerCase();
      var range = getFontWeightRange(rule);
      var unicodeRange = fontFaceUtils.getDescriptorValue(rule, 'unicode-range');
      var unicodeRanges = fontFaceUtils.parseUnicodeRanges(unicodeRange);
      var coversBasicLatin = !unicodeRange || unicodeRanges.some(function(candidateRange) {
        return candidateRange[0] <= 0x007e && candidateRange[1] >= 0x0020;
      });
      var distance = targetWeight < range[0]
        ? range[0] - targetWeight
        : targetWeight > range[1] ? targetWeight - range[1] : 0;
      return {
        rule: rule,
        score: (style === targetStyle ? 10000 : 0) +
          (distance === 0 ? 1000 : 0) +
          (coversBasicLatin ? 100 : 0) - distance,
        index: index
      };
    }).sort(function(a, b) {
      return b.score - a.score || a.index - b.index;
    })[0].rule;
  }

  // Custom CSS accepts embedded binaries. Page imports stay HTTP(S)-only.
  function inspectionSources(block) {
    return [...new Set(fontFaceUtils.extractFontFaceSources(block)
      .filter(source => source.supported && /^(?:https?:\/\/|data:[^,]*;base64,)/i.test(source.url))
      .map(source => source.url))];
  }

  function extractRemoteFontUrls(block) {
    var urls = [];
    fontFaceUtils.extractFontFaceSources(block).forEach(function(source) {
      if (source.supported && /^https?:\/\//i.test(source.url) && urls.indexOf(source.url) === -1) {
        urls.push(source.url);
      }
    });
    return urls;
  }

  function detectFontBinaryFormat(fontData) {
    var bytes = toUint8Array(fontData);
    if (bytes.byteLength < 4) return '';
    var signature = readTag(bytes, 0);
    if (signature === 'wOF2') return 'woff2';
    if (signature === 'wOFF') return 'woff';
    if (signature === 'OTTO') return 'otf';
    if (signature === '\x00\x01\x00\x00' || signature === 'true' || signature === 'typ1') return 'ttf';
    return '';
  }

  function replaceFontFaceUrl(block, targetUrl, replacementUrl) {
    return String(block || '').replace(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
      function(match, doubleQuoted, singleQuoted, unquoted) {
        var value = String(doubleQuoted || singleQuoted || unquoted || '').trim();
        return value === targetUrl ? 'url("' + replacementUrl + '")' : match;
      }
    );
  }

  function uniqueStrings(values) {
    var seen = {};
    return (Array.isArray(values) ? values : []).filter(function(value) {
      var key = String(value || '').trim();
      if (!key || seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  function rankStylesheetUrls(urls, fontName) {
    var familyToken = normalizeFontFamilyName(fontName).replace(/[^a-z0-9]+/g, '');
    return uniqueStrings(urls).filter(function(url) {
      return /^https?:\/\//i.test(url);
    }).map(function(url, index) {
      var lower = url.toLowerCase();
      var compact = lower.replace(/[^a-z0-9]+/g, '');
      var score = 0;
      if (familyToken && compact.indexOf(familyToken) !== -1) score += 100;
      if (/font|type|face/.test(lower)) score += 20;
      if (/\.css(?:[?#]|$)/i.test(url)) score += 5;
      return { url: url, score: score, index: index };
    }).sort(function(a, b) {
      return b.score - a.score || a.index - b.index;
    }).map(function(entry) {
      return entry.url;
    });
  }

  function escapeCssString(value) {
    return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function safeCapturedDescriptor(name, value) {
    var text = String(value || '').trim();
    if (!text) return '';
    if (name === 'weight' && /^(?:normal|bold|[\d.]+(?:\s+[\d.]+)?)$/i.test(text)) return text;
    if (name === 'style' && /^(?:normal|italic|oblique(?:\s+-?[\d.]+deg(?:\s+-?[\d.]+deg)?)?)$/i.test(text)) return text;
    if (name === 'stretch' && /^(?:normal|(?:ultra-|extra-|semi-)?(?:condensed|expanded)|[\d.]+%(?:\s+[\d.]+%)?)$/i.test(text)) return text;
    if (name === 'unicodeRange' && /^[uU+\dA-Fa-f?\s,\-]+$/.test(text)) return text;
    if (name === 'display' && /^(?:auto|block|swap|fallback|optional)$/i.test(text)) return text;
    return '';
  }

  function buildCapturedFontFaceRules(fontName, records) {
    var family = cleanFontFamilyName(fontName);
    var target = normalizeFontFamilyName(family);
    if (!target) return [];

    return uniqueStrings((Array.isArray(records) ? records : []).filter(function(record) {
      return record && normalizeFontFamilyName(record.family) === target &&
        typeof record.source === 'string' && record.source.trim();
    }).map(function(record) {
      var descriptors = record.descriptors && typeof record.descriptors === 'object'
        ? record.descriptors
        : {};
      var declarations = [
        'font-family: "' + escapeCssString(family) + '"',
        'src: ' + record.source.trim()
      ];
      [
        ['style', 'font-style'],
        ['weight', 'font-weight'],
        ['stretch', 'font-stretch'],
        ['unicodeRange', 'unicode-range'],
        ['display', 'font-display']
      ].forEach(function(entry) {
        var value = safeCapturedDescriptor(entry[0], descriptors[entry[0]]);
        if (value) declarations.push(entry[1] + ': ' + value);
      });
      return resolveFontFaceUrls('@font-face { ' + declarations.join('; ') + '; }', record.baseUrl);
    }));
  }

  function buildAdobeDynamicFontFaceRule(fontName, resourceUrls) {
    var family = cleanFontFamilyName(fontName);
    var familyMatch = normalizeFontFamilyName(family).match(/^([a-z0-9]+)-([ni])(\d)$/);
    if (!familyMatch) return '';

    var expectedPath = '/pf/tk/' + familyMatch[1] + '/' + familyMatch[2] + familyMatch[3] + '/m';
    var matchingUrl = uniqueStrings(resourceUrls).find(function(value) {
      try {
        var parsed = new URL(value);
        return parsed.protocol === 'https:' && parsed.hostname === 'use.typekit.net' &&
          parsed.pathname.toLowerCase() === expectedPath;
      } catch (_) {
        return false;
      }
    });
    if (!matchingUrl) return '';

    var weight = Number(familyMatch[3]) * 100;
    var style = familyMatch[2] === 'i' ? 'italic' : 'normal';
    var escapedUrl = matchingUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return '@font-face { font-family: "' + family + '"; src: url("' + escapedUrl + '"); ' +
      'font-weight: ' + weight + '; font-style: ' + style + '; }';
  }

  var api = {
    buildAdobeDynamicFontFaceRule: buildAdobeDynamicFontFaceRule,
    buildCapturedFontFaceRules: buildCapturedFontFaceRules,
    buildFontBinaryAxisDefinition: buildFontBinaryAxisDefinition,
    // Only the packaged worker sends these results. Structured cloning
    // loses WeakSet membership. Null means the decoder could not verify it.
    fromWorkerResult(definition) {
      if (!definition) return emptyAxisDefinition();
      verifiedDefinitions.add(definition);
      return definition;
    },
    hasVerifiedAxes: definition => verifiedDefinitions.has(definition),
    detectFontBinaryFormat: detectFontBinaryFormat,
    cleanFontFamilyName: cleanFontFamilyName,
    buildFontFaceAxisDefinition: buildFontFaceAxisDefinition,
    extractFontFaceBlocks: extractFontFaceBlocks,
    extractMatchingFontFaceRules: extractMatchingFontFaceRules,
    inspectionSources,
    inspectEmbeddedFont,
    extractRemoteFontUrls: extractRemoteFontUrls,
    extractStylesheetImportUrls: extractStylesheetImportUrls,
    getFontFormat: fontFaceUtils.getFontFormat,
    getFontMimeType: fontFaceUtils.getFontMimeType,
    normalizeFontFamilyName: normalizeFontFamilyName,
    rankStylesheetUrls: rankStylesheetUrls,
    mergeAxisDefinitions: mergeAxisDefinitions,
    combineFaces: combineFaces,
    readLocalFaces: readLocalFaces,
    replaceFontFaceUrl: replaceFontFaceUrl,
    resolveFontFaceUrls: resolveFontFaceUrls,
    selectBestFontFaceRule: selectBestFontFaceRule
  };

  root.AFFOPageFontUtils = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
