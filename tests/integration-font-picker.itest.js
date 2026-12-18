const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

test('font picker reuses rows, filters sections and rail, and refreshes favorites on reopening', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        await popupExec(driver, `
            return browser.storage.local.set({
                affoFavorites: { 'Picker favorite': { fontName: 'Lora', variableAxes: {} } },
                affoFavoritesOrder: ['Picker favorite']
            });
        `);
        await popupExec(driver, `document.getElementById('top-font-display').click();`);
        await driver.wait(async () => popupExec(driver, `
            return document.getElementById('font-picker-modal').classList.contains('visible') &&
                document.querySelectorAll('.font-picker-item').length > 1000;
        `), 15000);
        const initial = await popupExec(driver, `
            window.__pickerOriginalRows = Array.from(document.querySelectorAll('.font-picker-item'));
            return window.__pickerOriginalRows.map(node => node.textContent);
        `);
        for (const query of ['r', 'ro', 'roboto', ' lOrA ', 'Zilla Slab', 'NO MATCH FOR THIS FONT', '']) {
            const result = await popupExec(driver, `
                const input = document.getElementById('font-picker-search');
                input.value = ${JSON.stringify(query)};
                input.dispatchEvent(new Event('input', { bubbles: true }));
                const rows = Array.from(document.querySelectorAll('.font-picker-item'));
                return {
                    sameNodes: rows.every(node => window.__pickerOriginalRows.includes(node)),
                    visible: rows.filter(node => !node.hidden).map(node => node.textContent),
                    titles: Array.from(document.querySelectorAll('.font-picker-section-title:not([hidden])')).map(n => n.textContent),
                    letters: Array.from(document.querySelectorAll('.rail-letter:not([hidden])')).map(n => n.textContent)
                };
            `);
            assert.equal(result.sameNodes, true);
            const q = query.trim().toLowerCase();
            const rank = name => name.toLowerCase() === q ? 0 : name.toLowerCase().startsWith(q) ? 1 : 2;
            const expected = initial.filter(name => name.toLowerCase().includes(q));
            assert.deepEqual(result.visible, expected.sort((a, b) => rank(a) - rank(b)));
            if (query.startsWith('NO MATCH')) {
                assert.deepEqual(result.titles, []);
                assert.deepEqual(result.letters, []);
            }
        }
        const jump = await popupExec(driver, `
            const letter = Array.from(document.querySelectorAll('.rail-letter')).find(n => n.textContent === 'R');
            letter.click();
            return { scroll: document.getElementById('font-picker-list').scrollTop,
                anchor: document.getElementById('fp-section-R').offsetTop };
        `);
        assert.ok(jump.scroll > 0);
        assert.ok(Math.abs(jump.scroll - jump.anchor) <= 1);

        await popupExec(driver, `
            const filter = document.getElementById('font-picker-filter');
            filter.value = '*';
            filter.dispatchEvent(new Event('change'));
        `);
        await driver.wait(() => popupExec(driver, `return !!document.querySelector('#font-picker-filter option[value="CASL"]');`), 15000);
        const filtered = await popupExec(driver, `
            const filter = document.getElementById('font-picker-filter');
            const input = document.getElementById('font-picker-search');
            filter.value = 'wdth';
            filter.dispatchEvent(new Event('change'));
            input.value = 'Roboto';
            input.dispatchEvent(new Event('input'));
            const names = Array.from(document.querySelectorAll('.font-picker-item:not([hidden])'), node => node.textContent);
            input.value = '';
            filter.value = '';
            filter.dispatchEvent(new Event('change'));
            return names;
        `);
        assert.ok(filtered.includes('Roboto Flex'));
        assert.ok(!filtered.includes('Roboto Slab'));
        assert.ok(filtered.every(name => name.includes('Roboto')));

        // Exercise the shared click listener with a real selectable row.
        await popupExec(driver, `
            const item = Array.from(document.querySelectorAll('.font-picker-item')).find(n => n.textContent === 'Lora');
            item.click();
        `);
        await driver.wait(async () => popupExec(driver, `
            return document.getElementById('top-font-display').textContent === 'Lora' &&
                !document.getElementById('font-picker-modal').classList.contains('visible');
        `), 30000);
        await popupExec(driver, `
            return browser.storage.local.set({
                affoFavorites: { 'New favorite': { fontName: 'Inter', variableAxes: {} } },
                affoFavoritesOrder: ['New favorite']
            });
        `);
        await popupExec(driver, `document.getElementById('top-font-display').click();`);
        await driver.wait(async () => popupExec(driver, `
            return document.getElementById('font-picker-modal').classList.contains('visible') &&
                document.getElementById('fp-section-Favorites').nextElementSibling.textContent === 'Inter';
        `), 15000);
        assert.equal(await popupExec(driver, `
            return Array.from(document.querySelectorAll('.font-picker-item')).filter(n => n.textContent === 'Inter').length;
        `), 1, 'Favorites should not also appear in alphabetical sections');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('picker ignores stale standalone names and reconciles new metadata on the first filter', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    const open = async () => {
        await openPopup(driver);
        await popup("document.getElementById('top-font-display').click()");
        await driver.wait(() => popup("return document.getElementById('font-picker-modal').classList.contains('visible')"), 5000);
    };
    const names = () => popup("return Array.from(document.querySelectorAll('.font-picker-item:not([hidden])'), row => row.textContent)");
    const filter = async () => {
        await popup(`const select = document.getElementById('font-picker-filter');
            select.value = '*';
            select.dispatchEvent(new Event('change'));`);
        await driver.wait(() => popup("return !!document.querySelector('#font-picker-filter option[value=CASL]')"), 10000);
        return (await names()).sort();
    };
    try {
        await openPopup(driver);
        await popup(`return browser.storage.local.set({
            gfFamilyListCache: ['Obsolete List'], gfFamilyListTimestamp: Date.now(), gfMetadataTimestamp: 0
        }).then(() => true)`);
        await closePopup(driver);
        await open();
        const initial = new Set(await names());
        const registry = require('../src/data/gf-axis-registry.json');
        for (const { family } of registry.familyMetadataList) assert.ok(initial.has(family), family);
        assert.ok(!initial.has('Obsolete List'));
        // Simulate a registry refresh after the lightweight picker has opened.
        await popup(`return (async () => {
            const metadata = await fetch('data/gf-axis-registry.json').then(res => res.json());
            const sample = metadata.familyMetadataList.find(font => font.family === 'Roboto Flex');
            metadata.familyMetadataList.push({ ...sample, family: 'New Variable Family' });
            await browser.storage.local.set({ gfMetadataCache: metadata, gfMetadataTimestamp: Date.now() });
            return true;
        })()`);
        const first = await filter();
        assert.ok(first.includes('New Variable Family'));
        const { affoBuildCss2AxisRangesFromMetadata } = require('../src/font-url-utils');
        for (const [name, info] of Object.entries(affoBuildCss2AxisRangesFromMetadata(registry))) {
            if (info.variableTags.length) assert.ok(first.includes(name), name);
        }
        await closePopup(driver);
        await open();
        assert.deepEqual(await filter(), first);
    } finally {
        await teardown(driver, profileDir);
    }
});
