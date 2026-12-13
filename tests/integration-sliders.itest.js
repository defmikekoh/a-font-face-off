const { test } = require('node:test');
const assert = require('node:assert/strict');
const firefox = require('selenium-webdriver/firefox');
const { buildVariableTestFont } = require('./variable-font-fixture');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

test('slider bursts, text commits, axis reset, and immediate popup close preserve final configs', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        for (const [mode, positions] of [
            ['body-contact', ['body']], ['third-man-in', ['serif', 'sans', 'mono']], ['faceoff', ['top', 'bottom']]
        ]) {
            await popupExec(driver, `return performModeSwitch(${JSON.stringify(mode)});`);
            for (const position of positions) {
                const result = await popupExec(driver, `return (async () => {
                    const position = ${JSON.stringify(position)};
                    await loadFont(position, 'Roboto', { fontSource: 'local' });
                    Object.assign(getEffectiveFontDefinition('Roboto'), { axes: ['TEST'], ranges: { TEST: [-10, 10] },
                        steps: { TEST: 1 }, defaults: { TEST: 5 } });
                    generateFontControls(position, 'Roboto');
                    let writes = 0, previews = 0;
                    const originalSet = browser.storage.local.set.bind(browser.storage.local);
                    const originalApply = applyFont;
                    browser.storage.local.set = value => {
                        if ('affoUIState' in value) writes++;
                        return originalSet(value);
                    };
                    window.applyFont = (...args) => { previews++; return originalApply(...args); };
                    const input = document.getElementById(position + '-line-height');
                    for (const value of [1.1, 1.4, 1.9]) {
                        input.value = value;
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    const beforeCommit = { writes, previews };
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    const afterCommit = { writes, previews, lineHeight: getCurrentUIConfig(position).lineHeight,
                        preview: document.getElementById(position + '-font-text').style.lineHeight };
                    const axis = document.getElementById(position + '-TEST');
                    axis.value = 7;
                    axis.dispatchEvent(new Event('input', { bubbles: true }));
                    axis.dispatchEvent(new Event('change', { bubbles: true }));
                    const axisWrites = writes - afterCommit.writes;
                    const text = document.getElementById(position + '-TEST-text');
                    text.value = '0';
                    text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
                    text.dispatchEvent(new Event('blur'));
                    const zero = getCurrentUIConfig(position).variableAxes.TEST;
                    const textWrites = writes - afterCommit.writes - axisWrites;
                    axis.closest('.control-group').querySelector('.axis-reset-btn').click();
                    const reset = getCurrentUIConfig(position).variableAxes.TEST;
                    const mode = ${JSON.stringify(mode)};
                    const key = AFFOPopupPanelUtils.MODE_CONFIG[mode].stateKeys[position];
                    const stored = (await browser.storage.local.get('affoUIState')).affoUIState[mode][key];
                    browser.storage.local.set = originalSet;
                    window.applyFont = originalApply;
                    return { beforeCommit, afterCommit, axisWrites, textWrites, zero, reset: reset ?? null, stored };
                })();`);
                assert.deepEqual(result.beforeCommit, { writes: 3, previews: 0 }, position);
                assert.deepEqual(result.afterCommit, { writes: 3, previews: 1, lineHeight: 1.9, preview: '1.9' }, position);
                assert.equal(result.axisWrites, 1, position);
                assert.equal(result.textWrites, 1, 'Enter followed by blur must not save twice');
                assert.equal(result.zero, 0, 'Zero must remain a valid custom-axis value');
                assert.equal(result.reset, null);
                assert.deepEqual(result.stored.variableAxes, {});
                assert.equal(result.stored.lineHeight, 1.9);
            }
        }
        // Dispatch and close in the SAME browser task, before an animation frame or
        // a save promise can complete in the popup. No artificial flush on close.
        await driver.setContext(firefox.Context.CHROME);
        await driver.executeScript(`
            const b = Array.from(document.querySelectorAll('browser')).find(b => b.currentURI?.spec.includes('popup.html'));
            const sb = Cu.Sandbox(b.contentWindow, { sandboxPrototype: b.contentWindow, wantXrays: false });
            Cu.evalInSandbox("const slider = document.getElementById('top-line-height'); slider.value = '2.17'; slider.dispatchEvent(new Event('input', {bubbles:true}));", sb);
            document.getElementById('customizationui-widget-panel').hidePopup();
        `);
        await driver.setContext(firefox.Context.CONTENT);
        await openPopup(driver);
        const stored = await popupExec(driver, `return browser.storage.local.get('affoUIState');`);
        assert.equal(stored.affoUIState.faceoff.topFont.lineHeight, 2.17);
        // Select Face-off explicitly before checking its saved slider.
        await popupExec(driver, "return performModeSwitch('faceoff');");
        await driver.wait(async () => popupExec(driver, `return !!getCurrentUIConfig('top');`), 15000);
        assert.equal(await popupExec(driver, `return getCurrentUIConfig('top').lineHeight;`), 2.17);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('axis controls preserve fractional values, preview width and skip obsolete tags', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        await popupExec(driver, `return browser.storage.local.set({
            affoCustomFontsCss: '@font-face { font-family: "CDN Test"; src: local("Arial"); font-weight: 200 800; }',
            affoLocalFonts: ['Local Test'],
            affoCustomFontAxes: { 'Local Test': [
                { tag: 'wdth', min: 75, max: 125, defaultValue: 100 },
                { tag: 'TEST', min: 0, max: 1, defaultValue: 0 }
            ] }
        }).then(() => true);`);
        await closePopup(driver);
        await openPopup(driver);
        const result = await popupExec(driver, `return (async () => {
            await performModeSwitch('faceoff');
            await ensureCustomFontsLoaded();
            const registry = await fetch(browser.runtime.getURL('data/gf-axis-registry.json')).then(r => r.json());
            rememberGfMetadata(registry);
            const handjet = await getOrCreateFontDefinition('Handjet');
            await applyFontConfig('top', { fontName: 'Local Test', fontSource: 'local',
                variableAxes: { wdth: 89.5, TEST: 0.35, GONE: 1 } });
            const style = document.getElementById('top-font-text').style;
            const local = getCurrentUIConfig('top');
            const width = style.fontStretch;
            const variations = style.fontVariationSettings;
            await applyFontConfig('top', { fontName: 'CDN Test', fontWeight: 470, variableAxes: { wght: 450.5 } });
            return { step: handjet.steps.ELGR, local, width, variations,
                custom: getCurrentUIConfig('top') };
        })();`);
        assert.equal(result.step, 0.1);
        assert.equal(result.local.fontSource, 'local');
        assert.deepEqual(result.local.variableAxes, { wdth: 89.5, TEST: 0.35 });
        assert.equal(result.width, '89.5%');
        assert.match(result.variations, /"wdth" 89.5/);
        assert.equal(result.custom.fontWeight, 470);
        assert.deepEqual(result.custom.variableAxes, { wght: 450.5 });
    } finally {
        await teardown(driver, profileDir);
    }
});

test('local font file import stages metadata and saves only the axes', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        const options = await popupExec(driver, `return browser.storage.local.set({
            affoLocalFonts: ['Local VF'], affoCustomFontAxes: { Existing: [] }
        }).then(() => browser.runtime.getURL('options.html'));`);
        await closePopup(driver);
        await driver.get(options);
        await driver.executeScript("document.getElementById('customTab').click();");
        await driver.wait(() => driver.executeScript(`
            return document.getElementById('local-axis-family').value === 'Local VF' &&
                document.getElementById('custom-axes-editor').value.includes('Existing');
        `), 5000);
        await driver.executeScript(`
            const input = document.getElementById('local-axis-file');
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(arguments[0])], 'local.ttf'));
            input.files = transfer.files;
            input.dispatchEvent(new Event('change'));
        `, Array.from(new Uint8Array(buildVariableTestFont())));
        await driver.wait(() => driver.executeScript(`
            return document.getElementById('custom-axes-editor').value.includes('Local VF');
        `), 5000);
        const read = () => driver.executeAsyncScript(`
            const done = arguments[0];
            browser.storage.local.get('affoCustomFontAxes').then(data => done(data.affoCustomFontAxes));
        `);
        assert.deepEqual(await read(), { Existing: [] });
        await driver.executeScript("document.getElementById('save-axes').click();");
        await driver.wait(async () => (await read())['Local VF'], 5000);
        assert.deepEqual(await read(), { Existing: [], 'Local VF': [
            { tag: 'wght', min: 100, max: 1000, defaultValue: 300 },
            { tag: 'opsz', min: 9, max: 100, defaultValue: 100 }
        ] });
    } finally {
        await teardown(driver, profileDir);
    }
});

test('folder discovery, named instances, optical sizing and preview-only axis interpolation', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        const options = await popupExec(driver, "return browser.runtime.getURL('options.html');");
        await closePopup(driver);
        const page = await driver.getCurrentUrl();
        await driver.get(options);
        await driver.executeScript("document.getElementById('customTab').click();");
        await driver.wait(() => driver.executeScript("return !document.getElementById('custom-axes-editor').disabled"), 5000);
        await driver.executeScript(`
            const input = document.getElementById('local-folder');
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(arguments[0])], 'local.ttf'));
            input.files = transfer.files;
            input.dispatchEvent(new Event('change'));
        `, Array.from(new Uint8Array(require('./variable-font-fixture').buildNamedTestFont())));
        await driver.wait(() => driver.executeScript("return document.querySelector('#local-scan-list input')?.value === 'Named VF'"), 5000);
        await driver.executeScript(`
            for (const id of ['select-all-variable','add-local-selection','save-local-fonts']) document.getElementById(id).click();
        `);
        await driver.wait(() => driver.executeScript("return !!document.getElementById('local-fonts-status').textContent"), 5000);
        await driver.executeScript(`return browser.storage.local.set({ affoCustomFontAxes: {
            'Named VF': [{ tag: 'wght', min: 200, max: 800, defaultValue: 450 }]
        } })`);
        await driver.get(page);
        await openPopup(driver);
        const result = await popupExec(driver, `return (async () => {
            await performModeSwitch('faceoff');
            await loadFont('top', 'Named VF');
            const find = s => document.querySelector('#top-font-controls ' + s);
            const change = (el,value,type='change') => {
                el.value = value;
                el.dispatchEvent(new Event(type, { bubbles: true }));
            };
            const select = find('.instance-controls select');
            const name = select.options[1].textContent;
            change(find('#top-optical-sizing'), 'none');
            change(select, '0');
            const preset = buildPayload('top');
            const style = document.getElementById('top-font-text').style;
            const optical = style.fontOpticalSizing;
            find('details').open = true;
            find('[data-set="a"]').click();
            change(find('#top-wght'), '400', 'input');
            flushSliderEffects('top');
            find('[data-set="b"]').click();
            change(find('.axis-mix'), '50', 'input');
            const middle = style.fontVariationSettings;
            const unchanged = buildPayload('top').variableAxes.wght;
            find('.axis-use').click();
            const applied = buildPayload('top');
            find('.axis-play').click();
            await new Promise(r => setTimeout(r, 300));
            const moving = Number(find('.axis-mix').value);
            find('.axis-cancel').click();
            const restored = style.fontVariationSettings;
            find('[data-control="optical-sizing"].axis-reset-btn').click();
            const def = getEffectiveFontDefinition('Named VF');
            return { name, preset, optical, middle, unchanged, applied, moving, restored, reset: buildPayload('top'),
                ranges: def.ranges, defaults: def.defaults };
        })();`);
        assert.equal(result.name, 'Display Bold');
        assert.deepEqual(result.ranges, { wght: [200, 800], opsz: [9, 100] });
        assert.deepEqual(result.defaults, { wght: 450, opsz: 100 });
        assert.deepEqual(result.preset.variableAxes, { wght: 700, opsz: 72 });
        assert.equal(result.preset.fontOpticalSizing, 'none');
        assert.equal(result.optical, 'none');
        assert.match(result.middle, /"wght" 550/);
        assert.equal(result.unchanged, 400);
        assert.equal(result.applied.variableAxes.wght, 550);
        assert.ok(result.moving > 0);
        assert.match(result.restored, /"wght" 550/);
        assert.equal(result.reset.fontOpticalSizing, undefined);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Settings compares saved web axes, preserves edits on copy and accepts empty overrides', async () => {
    const { driver, profileDir } = await setup();
    try {
        const data = require('./variable-font-fixture').buildNamedWoff2().toString('base64');
        const weight = { tag: 'wght', min: 200, max: 1100, defaultValue: 450 };
        const draft = { Example: [weight, { tag: 'GRAD', min: -1, max: 1, defaultValue: 0 }] };
        await openPopup(driver);
        const options = await popupExec(driver, `return browser.storage.local.set({
            affoCustomFontsCss: '@font-face {font-family: Example; src:url("data:font/woff2;base64,${data}");}',
            affoCustomFontAxes: ${JSON.stringify(draft)}
        }).then(() => browser.runtime.getURL('options.html'));`);
        await driver.wait(() => popupExec(driver, `return browser.runtime.sendMessage({type:'affoCatalog'})
            .then(items => items.some(item => item.name === 'Example'))`), 5000);
        const lookup = () => popupExec(driver, `return browser.runtime.sendMessage({
            type:'affoCatalogFamily',fontName:'Example',metadataOnly:true})`);
        assert.deepEqual(await lookup(), { metadata: null });
        await popupExec(driver, "return browser.runtime.sendMessage({type:'affoCustomFontAxes',fontName:'Example'})");
        const saved = await lookup();
        assert.equal(saved.rule, undefined);
        assert.deepEqual(saved.metadata.ranges.wght, [100, 1000]);
        await closePopup(driver);
        await driver.get(options);
        const run = script => driver.executeScript(script);
        const click = id => run(`document.getElementById('${id}').click()`);
        const read = () => run("return browser.storage.local.get('affoCustomFontAxes').then(data=>data.affoCustomFontAxes)");
        await click('customTab');
        await driver.wait(() => run("return !document.getElementById('copy-axes').disabled"), 5000);
        const snapshot = await run(`return ['axis-comparison','axis-warnings','axis-instances'].map(id=>document.getElementById(id).textContent)`);
        assert.match(snapshot[0], /100–1000.*200–1100/);
        assert.match(snapshot[1], /wght.*outside/);
        assert.match(snapshot[1], /GRAD.*not detected/);
        assert.match(snapshot[2], /Display Bold.*700/);
        await click('copy-axes');
        const updated = await run("return JSON.parse(document.getElementById('custom-axes-editor').value)");
        assert.deepEqual(updated.Example, [...draft.Example, { tag: 'opsz', min: 9, max: 100, defaultValue: 100 }]);
        assert.deepEqual(await read(), draft);
        await run("document.getElementById('custom-axes-editor').value = '[]'");
        await click('save-axes');
        assert.match(await run("return document.getElementById('axes-status').textContent"), /Error/);
        assert.deepEqual(await read(), draft);
        await run("document.getElementById('custom-axes-editor').value = ''");
        await click('save-axes');
        await driver.wait(async () => Object.keys(await read()).length === 0, 5000);
        await driver.navigate().refresh();
        await click('customTab');
        await driver.wait(() => run("return !document.getElementById('custom-axes-editor').disabled"), 5000);
        assert.equal(await run("return document.getElementById('custom-axes-editor').value"), '');
    } finally {
        await teardown(driver, profileDir);
    }
});
