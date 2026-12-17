// Skipping direct matches still lets a caption, heading or formula
// inherit an override from its parent. Preserve the outer element's face and
// size so that subscripts and other nested text retain their relative sizes.
globalThis.AFFOTextProtection = (() => {
    'use strict';
    const active = new Set();
    const properties = ['font-family', 'font-size', 'line-height'];
    const saved = new Map();
    let prepared = new WeakMap();

    function measure(el) {
        const css = getComputedStyle(el);
        return properties.map(prop => css.getPropertyValue(prop));
    }

    function roots(root) {
        const nodes = root.firstElementChild ? Array.from(root.querySelectorAll(AFFO_SPECIAL_TEXT)) : [];
        if (root.nodeType === 1 && root.matches(AFFO_SPECIAL_TEXT)) nodes.unshift(root);
        return nodes.filter(el => el.style && !el.closest('[data-affo-guard],.no-affo') && !el.parentElement?.closest(AFFO_SPECIAL_TEXT));
    }

    // Popup insertion may precede the storage event. Preparation alone must
    // not modify the document if the operation is cancelled.
    function prepare() {
        if (active.size) return;
        prepared = new WeakMap();
        for (const el of roots(document)) prepared.set(el, measure(el));
    }

    function protect(nodes) {
        const readings = nodes.map(el => prepared.get(el) || measure(el));
        nodes.forEach((el, index) => {
            const values = readings[index];
            const original = properties.map(prop => [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
            saved.set(el, { original, values, hadStyle: el.hasAttribute('style') });
            properties.forEach((prop, i) => el.style.setProperty(prop, values[i], 'important'));
        });
    }

    function restore(el, { original, values, hadStyle }) {
        properties.forEach((prop, i) => {
            if (el.style.getPropertyValue(prop) !== values[i] || el.style.getPropertyPriority(prop) !== 'important') return;
            el.style.setProperty(prop, ...original[i]);
        });
        if (!hadStyle && el.getAttribute('style') === '') el.removeAttribute('style');
        saved.delete(el);
    }

    const observer = new MutationObserver(records => {
        const added = new Set();
        let removed = false;
        for (const record of records) {
            if (record.removedNodes.length) removed = true;
            for (const node of record.addedNodes) {
                if (node.nodeType !== 1 || !node.isConnected) continue;
                for (const el of roots(node)) if (!saved.has(el)) added.add(el);
            }
        }
        if (removed) {
            for (const [el, state] of saved) if (!el.isConnected) restore(el, state);
        }
        if (!added.size) return;
        // Newly parsed paragraphs can already match the Body stylesheet.
        // Read their original cascade synchronously before the next paint.
        const sheet = document.getElementById('a-font-face-off-style-body')?.sheet;
        const suspend = sheet && !sheet.disabled;
        if (suspend) sheet.disabled = true;
        try { protect([...added]); }
        finally { if (suspend) sheet.disabled = false; }
    });

    function setActive(owner, enabled) {
        if (enabled) {
            const first = !active.size;
            active.add(owner);
            if (!first) return;
            protect(roots(document));
            prepared = new WeakMap();
            observer.observe(document, { childList: true, subtree: true });
        } else if (active.delete(owner) && !active.size) {
            observer.disconnect();
            for (const [el, state] of saved) restore(el, state);
        }
    }
    return { prepare, setActive };
})();
