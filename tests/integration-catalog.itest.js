const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');
const { buildNamedTestFont, buildNamedWoff2 } = require('./variable-font-fixture');

test('custom catalog retrieves one family, reuses discovery, and invalidates only changed rules', async () => {
    const server = createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(Buffer.from(buildNamedTestFont()));
    });
    const { driver, profileDir } = await setup();
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const base = 'http://127.0.0.1:' + server.address().port;
        const rule = name => `@font-face { font-family: "${name}"; src: url("${base}/${name}.ttf"); }`;
        const popup = script => popupExec(driver, script);
        const seed = css => popup(`return browser.storage.local.set({
            affoCustomFontsCss: ${JSON.stringify(css)},
            affoSubstackRoulette: false
        }).then(()=>true)`);
        const lookup = name => popup(`return browser.runtime.sendMessage({type:'affoCatalogFamily',fontName:'${name}'})`);
        await openPopup(driver);
        await seed(rule('Probe') + rule('Other'));
        await closePopup(driver);
        await openPopup(driver);
        const result = await popup(`return (async () => {
            await ensureCustomFontsLoaded();
            const index = await browser.runtime.sendMessage({type:'affoCatalog'});
            const initial = !!document.getElementById('affo-custom-fonts') ||
                !!getEffectiveFontDefinition('Probe').fontFaceRule;
            await loadFont('line', 'Probe', {restoreAxes:{wght:500},suppressImmediateApply:true});
            const def = getEffectiveFontDefinition('Probe');
            return {initial, names:index.map(x=>x.name), indexHasRule:JSON.stringify(index).includes('font-face'),
                instances:def.instances?.length, axes:def.axes,
                injected:document.getElementById('affo-custom-font-Probe')?.textContent,
                other:!!document.getElementById('affo-custom-font-Other')};
        })()`);
        assert.equal(result.initial, false);
        assert.ok(result.names.includes('Probe') && result.names.includes('Other'));
        assert.equal(result.indexHasRule, false);
        assert.equal(result.injected, rule('Probe'));
        assert.equal(result.other, false);
        assert.ok(result.instances > 0);
        const info = await popup(`return (async () => {
            await browser.runtime.sendMessage({ type: 'flushFontCache' });
            return browser.runtime.sendMessage({ type: 'getFontCacheInfo' });
        })()`);
        assert.equal(info.ok, true);
        assert.equal(info.count, 1);
        assert.equal(info.totalSize, buildNamedTestFont().byteLength);
        assert.ok(info.oldestTimestamp > 0);
        assert.equal(info.oldestTimestamp, info.newestTimestamp);
        const first = await lookup('Probe');
        assert.deepEqual(first.metadata.axes, result.axes);
        await seed(rule('Probe') + rule('Third'));
        await driver.wait(async () => !(await lookup('Other')), 4000);
        assert.deepEqual((await lookup('Probe')).metadata, first.metadata);
        await closePopup(driver);
        await openPopup(driver);
        const cached = await popup(`return (async () => {
            await ensureCustomFontsLoaded();
            const def = getEffectiveFontDefinition('Probe');
            const lazy = !def.fontFaceRule;
            await loadFont('line','Probe',{suppressImmediateApply:true});
            return {lazy,tags:def.cachedTags,axes:def.axes,instances:def.instances?.length};
        })()`);
        assert.equal(cached.lazy, true);
        assert.deepEqual(cached.tags, result.axes);
        assert.deepEqual(cached.axes, result.axes);
        assert.equal(cached.instances, result.instances);
        await seed(rule('Probe').replace('Probe.ttf','new.ttf'));
        await driver.wait(async () => (await lookup('Probe')).hash !== first.hash, 4000);
        assert.equal((await lookup('Probe')).metadata, null);
    } finally {
        server.close();
        await teardown(driver, profileDir);
    }
});

test('Google family selection leaves the complete popup axis index for explicit filtering', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        const result = await popupExec(driver, `return (async () => {
            const build = window.affoBuildCss2AxisRangesFromMetadata;
            let builds = 0;
            window.affoBuildCss2AxisRangesFromMetadata = metadata => {
                builds++;
                return build(metadata);
            };
            const def = await getOrCreateFontDefinition('Roboto Flex');
            const lazy = builds === 0;
            const index = await ensureCss2AxisRanges();
            return { lazy, builds, selected: def.axes, indexed: index['Roboto Flex'].variableTags };
        })()`);
        assert.equal(result.lazy, true);
        assert.equal(result.builds, 1);
        assert.ok(result.selected.includes('GRAD'));
        assert.deepEqual(result.selected.sort(), result.indexed.sort());
    } finally {
        await teardown(driver, profileDir);
    }
});

test('picker skips verified families, reads embedded axes, reports files left and stops active downloads', async () => {
    const requests = [];
    let aborted = false;
    const server = createServer((req, res) => {
        requests.push(req.url);
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.url === '/slow' && !aborted) {
            res.on('close', () => { aborted = true; });
            return;
        }
        res.end(Buffer.from(buildNamedTestFont()));
    });
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    const click = id => popup(`document.getElementById('${id}').click()`);
    const status = () => popup("return document.getElementById('font-filter-status').textContent");
    const catalog = () => popup("return browser.runtime.sendMessage({type:'affoCatalog'})");
    const openPicker = async () => {
        await openPopup(driver);
        await click('top-font-display');
        await driver.wait(() => popup("return document.getElementById('font-picker-modal').classList.contains('visible')"), 5000);
        await popup(`const filter = document.getElementById('font-picker-filter');
            filter.value = '*';
            filter.dispatchEvent(new Event('change'));`);
        await driver.wait(() => popup("return !!document.querySelector('#font-picker-filter option[value=CASL]')"), 10000);
    };
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = 'http://127.0.0.1:' + server.address().port;
        const data = 'data:font/woff2;base64,' + buildNamedWoff2().toString('base64');
        const face = (name, src) => `@font-face { font-family: "${name}"; src: url("${src}"); }`;
        const css = face('Embedded', data) + face('Embedded', data) +
            face('Remote', url + '/first') + face('Remote', url + '/slow') + face('Last', url + '/last');
        await openPicker();
        const initial = await catalog();
        assert.ok(initial.every(entry => entry.bundled && Array.isArray(entry.tags)));
        assert.equal(initial.reduce((sum, entry) => sum + entry.files, 0), 77);
        await click('font-filter-scan');
        await driver.wait(async () => (await status()).includes('Already checked'), 3000);
        const info = await popup("return browser.runtime.sendMessage({type:'getFontCacheInfo'})");
        assert.equal(info.count, 0);
        await popup(`return browser.storage.local.set({affoCustomFontsCss:${JSON.stringify(css)}}).then(() => true)`);
        await driver.wait(async () => (await catalog()).some(entry => entry.name === 'Embedded' && entry.files === 1), 5000);
        await closePopup(driver);
        await openPicker();
        await click('font-filter-scan');
        await driver.wait(async () => requests.includes('/slow') && (await status()).includes('2 files left'), 5000);
        assert.match(await status(), /Remote.*2 families/);
        await click('font-filter-stop');
        await driver.wait(() => aborted, 4000);
        assert.match(await status(), /Stopped/);
        assert.deepEqual(requests, ['/first', '/slow']);
        const saved = await popup("return browser.runtime.sendMessage({type:'affoCatalogFamily',fontName:'Embedded'})");
        assert.deepEqual(saved.metadata.ranges.opsz, [9, 100]);
        assert.equal(saved.metadata.instances[0].name, 'Display Bold');
        assert.equal((await catalog()).find(entry => entry.name === 'Remote').tags, undefined);
        await click('font-filter-scan');
        await driver.wait(async () => (await status()).startsWith('Checked'), 8000);
        assert.deepEqual(requests, ['/first', '/slow', '/slow', '/last']);
        await closePopup(driver);
        await openPicker();
        await click('font-filter-scan');
        await driver.wait(async () => (await status()).includes('Already checked'), 3000);
        assert.equal(requests.length, 4);
        await popup("return browser.runtime.sendMessage({type:'clearFontCache'})");
        const cleared = await catalog();
        assert.ok(cleared.filter(item => item.bundled).every(item => item.tags.length === 0));
        assert.equal(cleared.find(item => item.name === 'Embedded').tags, undefined);
    } finally {
        server.closeAllConnections();
        server.close();
        await teardown(driver, profileDir);
    }
});
