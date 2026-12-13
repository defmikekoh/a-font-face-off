/* global module */
// Derived data only. Options and sync own the original affoCustomFontsCss.
(function (root) {
  'use strict';

  function splitFamilies(css) {
    const families = new Map();
    for (const [rule] of css.matchAll(/@font-face\s*{[\s\S]*?}/gi)) {
      const name = rule.match(/font-family\s*:\s*(['"]?)([^;'"]+)\1\s*;/i)?.[2].trim();
      if (!name) continue;
      if (!families.has(name)) families.set(name, []);
      families.get(name).push(rule);
    }
    return families;
  }

  const schema = 2; // Earlier entries could mark embedded fonts as descriptor-only.
  function create() {
    let database;
    let index;
    let pending = Promise.resolve();

    function open() {
      if (!database) {
        database = new Promise((resolve, reject) => {
          const request = root.indexedDB.open('affo-family-catalog', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('catalog');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); database = null; index = null; };
            resolve(db);
          };
        }).catch(error => { database = null; throw error; });
      }
      return database;
    }

    async function transaction(mode, run) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('catalog', mode);
        tx.onabort = () => reject(tx.error || new Error('Font catalog transaction aborted'));
        const result = run(tx.objectStore('catalog'));
        tx.oncomplete = () => resolve(result?.result);
      });
    }
    const read = key => transaction('readonly', store => store.get(key));

    // Serialize rebuilds and metadata writes so an older discovery cannot
    // overwrite metadata for a replacement family.
    function serialize(task) {
      const result = pending.then(task);
      pending = result.catch(() => {});
      return result;
    }

    async function bundled(path) {
      const response = await fetch(browser.runtime.getURL(path));
      if (!response.ok) throw new Error('Cannot load ' + path);
      return response.text();
    }

    async function rebuild(css, previous) {
      const families = splitFamilies(css || await bundled('custom-fonts-starter.css'));
      const pinned = splitFamilies(await bundled('sil-fonts.css'));
      const verified = JSON.parse(await bundled('data/bundled-axes.json'));
      for (const [name, rules] of pinned) families.set(name, rules);
      const old = new Map(previous?.entries?.map(item => [item.name, item]));
      const entries = [];
      const changed = new Map();
      const packaged = new Map();
      for (const [name, rules] of families) {
        const rule = rules.join('\n');
        const bytes = new TextEncoder().encode(rule);
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
        const prior = old.get(name);
        const built = verified[name];
        if (built && built.hash === hash) {
          entries.push({ name, hash, files: built.files, tags: built.metadata.axes, bundled: true });
          packaged.set(name, built.metadata);
        } else if (prior?.hash === hash && previous.schema === schema && !prior.bundled) {
          entries.push(prior);
        } else {
          // A CSS source list names alternative formats for one face. Count
          // repeated source lists once, just as the inspection worker does.
          const sources = new Set();
          for (const block of rules) {
            const urls = root.AFFOPageFontUtils.inspectionSources(block);
            if (urls.length) sources.add(urls.join('\n'));
          }
          const entry = { name, hash, files: sources.size };
          if (prior?.hash === hash && prior.tags && !prior.bundled && !/data:/i.test(rule)) entry.tags = prior.tags;
          entries.push(entry);
        }
        if (prior?.hash !== hash) changed.set(name, rule);
        old.delete(name);
      }
      const next = { schema, version: browser.runtime.getManifest().version, entries };
      await transaction('readwrite', store => {
        for (const name of old.keys()) {
          store.delete('rule:' + name);
          store.delete('axes:' + name);
        }
        for (const [name, rule] of changed) store.put(rule, 'rule:' + name);
        for (const [name, metadata] of packaged) store.put(metadata, 'axes:' + name);
        for (const entry of entries) {
          if (!entry.tags) store.delete('axes:' + entry.name);
        }
        store.put(next, 'index');
      });
      index = next;
      return index;
    }

    async function current() {
      if (index) return index;
      const saved = await read('index');
      if (saved?.schema === schema && !saved.dirty && saved.version === browser.runtime.getManifest().version) {
        index = saved;
        return index;
      }
      const data = await browser.storage.local.get('affoCustomFontsCss');
      return rebuild(data.affoCustomFontsCss, saved);
    }

    function replace(css) {
      return serialize(async () => {
        const previous = index || await read('index');
        index = null;
        if (previous) await transaction('readwrite', store => store.put({ ...previous, dirty: true }, 'index'));
        await rebuild(css, previous);
      });
    }

    function lookup(name, { inspection = false, metadataOnly = false } = {}) {
      return serialize(async () => {
        const entry = (await current()).entries.find(item => item.name === name);
        if (!entry) return null;
        const metadata = entry.tags ? await read('axes:' + name) : null;
        if (metadataOnly || (inspection && metadata)) return { metadata };
        const rule = await read('rule:' + name);
        return { rule, metadata, hash: entry.hash };
      });
    }

    function saveBatch(records) {
      return serialize(async () => {
        const catalog = await current();
        const pending = new Map(records.map(record => [record.name, record]));
        const writes = [];
        const entries = catalog.entries.map(entry => {
          const record = pending.get(entry.name);
          if (!record || entry.hash !== record.hash || entry.bundled) return entry;
          writes.push(record);
          return { ...entry, tags: record.metadata.axes };
        });
        if (!writes.length) return;
        const next = { ...catalog, entries };
        await transaction('readwrite', store => {
          for (const { name, metadata } of writes) store.put(metadata, 'axes:' + name);
          store.put(next, 'index');
        });
        index = next;
      });
    }

    function clearAxes() {
      return serialize(async () => {
        const catalog = index || await read('index');
        if (!catalog) return;
        const next = { ...catalog, entries: catalog.entries.map(entry => {
          if (entry.bundled) return entry;
          return { name: entry.name, hash: entry.hash, files: entry.files };
        }) };
        await transaction('readwrite', store => {
          for (const entry of catalog.entries) if (!entry.bundled) store.delete('axes:' + entry.name);
          store.put(next, 'index');
        });
        index = null;
      });
    }

    return { list: () => serialize(async () => (await current()).entries), lookup, saveBatch, replace, clearAxes };
  }

  root.AFFOFontCatalog = create();
  if (typeof module !== 'undefined' && module.exports) module.exports = { splitFamilies, create };
})(globalThis);
