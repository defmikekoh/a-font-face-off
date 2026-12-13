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
      for (const [name, rules] of splitFamilies(await bundled('sil-fonts.css'))) families.set(name, rules);
      const old = new Map(previous?.entries?.map(item => [item.name, item]));
      const entries = [];
      const changed = new Map();
      for (const [name, rules] of families) {
        const rule = rules.join('\n');
        const bytes = new TextEncoder().encode(rule);
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
        if (old.get(name)?.hash === hash) entries.push(old.get(name));
        else {
          entries.push({ name, hash });
          changed.set(name, rule);
        }
        old.delete(name);
      }
      const next = { version: browser.runtime.getManifest().version, entries };
      await transaction('readwrite', store => {
        for (const name of old.keys()) {
          store.delete('rule:' + name);
          store.delete('axes:' + name);
        }
        for (const [name, rule] of changed) {
          store.put(rule, 'rule:' + name);
          store.delete('axes:' + name);
        }
        store.put(next, 'index');
      });
      index = next;
      return index;
    }

    async function current() {
      if (index) return index;
      const saved = await read('index');
      if (saved && !saved.dirty && saved.version === browser.runtime.getManifest().version) {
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

    function lookup(name) {
      return serialize(async () => {
        const entry = (await current()).entries.find(item => item.name === name);
        if (!entry) return null;
        const rule = await read('rule:' + name);
        const metadata = entry.tags ? await read('axes:' + name) : null;
        return { rule, metadata, hash: entry.hash };
      });
    }

    function save(name, hash, metadata) {
      return serialize(async () => {
        const catalog = await current();
        const entry = catalog.entries.find(item => item.name === name);
        if (!entry || entry.hash !== hash) return;
        const next = { ...catalog, entries: catalog.entries.map(item =>
          item === entry ? { ...item, tags: metadata.axes } : item) };
        await transaction('readwrite', store => {
          store.put(metadata, 'axes:' + name);
          store.put(next, 'index');
        });
        index = next;
      });
    }

    function clearAxes() {
      return serialize(async () => {
        const catalog = index || await read('index');
        if (!catalog) return;
        const next = { ...catalog, entries: catalog.entries.map(({ name, hash }) => ({ name, hash })) };
        await transaction('readwrite', store => {
          for (const entry of catalog.entries) store.delete('axes:' + entry.name);
          store.put(next, 'index');
        });
        index = null;
      });
    }

    return { list: () => serialize(async () => (await current()).entries), lookup, save, replace, clearAxes };
  }

  root.AFFOFontCatalog = create();
  if (typeof module !== 'undefined' && module.exports) module.exports = { splitFamilies, create };
})(globalThis);
