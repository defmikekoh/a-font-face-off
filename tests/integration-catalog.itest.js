const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');
const { buildNamedTestFont } = require('./variable-font-fixture');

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
