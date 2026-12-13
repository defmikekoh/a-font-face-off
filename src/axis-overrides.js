/* global module */
// Manual entries describe slider controls. Detected instances stay with
// the font and are never written into the synced overrides file.
(function (root) {
  'use strict';

  function validateAxis(axis, family) {
    const tag = axis?.tag;
    if (typeof tag !== 'string' || !/^[\x20-\x7e]{4}$/.test(tag) || !tag.trim() || /["\\]/.test(tag)) {
      throw new Error(`"${family}" needs a four-character printable ASCII tag without double quotes or backslashes.`);
    }
    const label = `"${family}" · ${tag}`;
    for (const key of ['min', 'max', 'defaultValue']) {
      if (!Number.isFinite(axis[key])) throw new Error(`${label} needs a finite number for ${key}.`);
    }
    if (axis.min >= axis.max) throw new Error(`${label} needs min below max.`);
    if (axis.defaultValue < axis.min || axis.defaultValue > axis.max) {
      throw new Error(`${label} needs a defaultValue between ${axis.min} and ${axis.max}.`);
    }
  }

  function parse(text) {
    const data = text.trim() ? JSON.parse(text) : {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Use a JSON object mapping family names to arrays of axes.');
    }
    for (const [family, list] of Object.entries(data)) {
      if (!family.trim()) throw new Error('Enter a family name.');
      if (!Array.isArray(list)) throw new Error(`"${family}" needs an array of axes.`);
      const seen = new Set();
      for (const axis of list) {
        validateAxis(axis, family);
        if (seen.has(axis.tag)) throw new Error(`"${family}" lists ${axis.tag} twice.`);
        seen.add(axis.tag);
      }
    }
    return data;
  }

  function definitions(data) {
    const result = Object.create(null);
    for (const [name, list] of Object.entries(data || {})) {
      if (!Array.isArray(list)) continue;
      const axes = [], ranges = {}, defaults = {};
      for (const axis of list) {
        // Older or synced JSON can predate validation. Leave the stored
        // document editable while keeping malformed controls out of the UI.
        try { validateAxis(axis, name); } catch (_) { continue; }
        if (!ranges[axis.tag]) axes.push(axis.tag);
        ranges[axis.tag] = [axis.min, axis.max];
        defaults[axis.tag] = axis.defaultValue;
      }
      if (axes.length) result[name] = { axes, ranges, defaults };
    }
    return result;
  }

  function detectedAxes(metadata) {
    return metadata.axes.map(tag => ({
      tag, min: metadata.ranges[tag][0], max: metadata.ranges[tag][1], defaultValue: metadata.defaults[tag]
    }));
  }

  function warnings(family, list, metadata) {
    if (!metadata) return [];
    const messages = [];
    for (const { tag, min, max } of list) {
      const range = metadata.ranges[tag];
      if (!range) messages.push(`${family} · ${tag} was not detected and may have no effect.`);
      else if (min < range[0] || max > range[1]) {
        messages.push(`${family} · ${tag} uses ${min}–${max}, outside the detected range of ${range[0]}–${range[1]}.`);
      }
    }
    return messages;
  }

  root.AFFOAxisOverrides = { parse, definitions, detectedAxes, warnings };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.AFFOAxisOverrides;
})(globalThis);
