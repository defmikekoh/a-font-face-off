// Resolve declared text families without loading faces or measuring each owner.
globalThis.AFFOFontDetection = (() => {
    'use strict';
    let ignored = new Set();
    let revision = 0;
    let specialized;
    let faceCount;
    // Only skip ranges wholly inside private-use or dedicated emoji blocks.
    // Mixed symbol/math blocks and unknown coverage stay eligible.
    const blocks = [
        [0xe000, 0xf8ff], [0xf0000, 0xffffd], [0x100000, 0x10fffd],
        [0x1f1e6, 0x1f1ff], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff],
        [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff]
    ];
    function specializedRange(range) {
        const match = /^U\+([\da-f]{1,6})(?:-([\da-f]{1,6}))?$/i.exec(range.trim());
        if (!match) return false;
        const start = parseInt(match[1], 16);
        const end = match[2] ? parseInt(match[2], 16) : start;
        return start <= end && blocks.some(([low, high]) => start >= low && end <= high);
    }

    function nameOf(raw) {
        return raw.trim().replace(/^(["'])(.*)\1$/, '$2').replace(/\\(["'\\,])/g, '$1');
    }

    function indexFaces(faces) {
        const coverage = new Map();
        for (const face of faces) {
            const key = nameOf(face.family).toLowerCase();
            // A single text subset disqualifies the entire family.
            if (coverage.get(key) !== false) {
                coverage.set(key, !!face.unicodeRange && face.unicodeRange.split(',').every(specializedRange));
            }
        }
        return new Set([...coverage].filter(([, only]) => only).map(([key]) => key));
    }

    function split(stack) {
        // Keep the original CSS tokens for replay, including quoted commas.
        return (stack.match(/(?:[^,"'\\]|\\.|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')+/g) || [])
            .map(part => part.trim()).filter(Boolean);
    }

    function resolve(stack) {
        const faces = document.fonts;
        if (!specialized || faceCount !== faces.size) {
            specialized = indexFaces(faces);
            faceCount = faces.size;
        }
        const tokens = split(stack);
        const names = tokens.map(nameOf);
        const keys = names.map(name => name.toLowerCase());
        const index = keys.findIndex(key => !ignored.has(key) && !specialized.has(key));
        return { tokens, keys, index, name: names[index] || '' };
    }

    return {
        resolve,
        get revision() { return revision; },
        invalidate() { specialized = null; },
        setIgnored(list) {
            revision++;
            ignored = new Set((Array.isArray(list) ? list : []).map(value => nameOf(String(value)).toLowerCase()));
        }
    };
})();
