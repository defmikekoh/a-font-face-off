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

test('Manage axes opens Settings, where scans skip verified families, stop, resume and refresh the picker', async () => {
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
    const settings = script => driver.executeScript(script);
    const click = id => settings(`document.getElementById('${id}').click()`);
    const status = () => settings("return document.getElementById('axis-scan-status').textContent");
    const catalog = () => settings("return browser.runtime.sendMessage({type:'affoCatalog'})");
    const openPicker = async () => {
        await openPopup(driver);
        await popup("document.getElementById('top-font-display').click()");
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
        const original = await driver.getWindowHandle();
        assert.equal(await popup("return !!document.getElementById('font-filter-scan')"), false);
        await popup("document.getElementById('manage-axes').click()");
        const tab = await driver.wait(async () => (await driver.getAllWindowHandles()).find(id => id !== original), 5000);
        await driver.switchTo().window(tab);
        await driver.wait(async () => (await driver.getCurrentUrl()).endsWith('options.html#axis-overrides'), 5000);
        await driver.wait(() => settings("return !document.getElementById('custom-axes-editor').disabled"), 5000);
        assert.equal(await settings("return document.getElementById('customTab').classList.contains('active')"), true);
        const initial = await catalog();
        assert.ok(initial.every(entry => entry.bundled && Array.isArray(entry.tags)));
        assert.equal(initial.reduce((sum, entry) => sum + entry.files, 0), 77);
        await click('scan-custom-axes');
        await driver.wait(async () => (await status()).includes('Already checked'), 3000);
        const info = await settings("return browser.runtime.sendMessage({type:'getFontCacheInfo'})");
        assert.equal(info.count, 0);
        await settings(`return browser.storage.local.set({affoCustomFontsCss:${JSON.stringify(css)}}).then(() => true)`);
        await driver.wait(async () => (await catalog()).some(entry => entry.name === 'Embedded' && entry.files === 1), 5000);
        await driver.navigate().refresh();
        await driver.wait(() => settings("return Array.from(document.getElementById('axis-family').options).some(o=>o.value==='Remote')"), 5000);
        await settings("document.getElementById('axis-family').value='Remote'; document.getElementById('custom-axes-editor').value='  {}';");
        await click('scan-custom-axes');
        await driver.wait(async () => requests.includes('/slow') && (await status()).includes('2 files left'), 5000);
        assert.match(await status(), /Remote.*2 families/);
        await click('stop-custom-axes');
        await driver.wait(async () => aborted && (await status()).startsWith('Stopped'), 4000);
        assert.match(await status(), /Stopped/);
        assert.deepEqual(requests, ['/first', '/slow']);
        const saved = await settings("return browser.runtime.sendMessage({type:'affoCatalogFamily',fontName:'Embedded'})");
        assert.deepEqual(saved.metadata.ranges.opsz, [9, 100]);
        assert.equal(saved.metadata.instances[0].name, 'Display Bold');
        assert.equal((await catalog()).find(entry => entry.name === 'Remote').tags, undefined);
        await click('scan-custom-axes');
        await driver.wait(async () => (await status()).startsWith('Scan complete'), 8000);
        assert.deepEqual(requests, ['/first', '/slow', '/slow', '/last']);
        assert.match(await status(), /2 verified/);
        await driver.wait(() => settings("return document.querySelector('#axis-comparison tbody').textContent.includes('opsz')"), 5000);
        assert.equal(await settings("return document.getElementById('custom-axes-editor').value"), '  {}');
        await click('scan-custom-axes');
        await driver.wait(async () => (await status()).includes('Already checked'), 3000);
        await driver.switchTo().window(original);
        await openPicker();
        assert.equal(await popup(`return Array.from(document.querySelectorAll('.font-picker-item:not([hidden])'))
            .some(item => item.textContent === 'Remote')`), true);
        await closePopup(driver);
        await driver.switchTo().window(tab);
        assert.equal(requests.length, 4);
        await settings("return browser.runtime.sendMessage({type:'clearFontCache'})");
        const cleared = await catalog();
        assert.ok(cleared.filter(item => item.bundled).every(item => item.tags.length === 0));
        assert.equal(cleared.find(item => item.name === 'Embedded').tags, undefined);
    } finally {
        server.closeAllConnections();
        server.close();
        await teardown(driver, profileDir);
    }
});

test('Settings shows a failed filename, folds multiple errors and clears them on retry', async () => {
    let repaired = false;
    const server = createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (!repaired && req.url.startsWith('/GuardianTextEgyptian-Medium.woff2.woff2')) {
            res.writeHead(403).end();
        } else {
            res.end(Buffer.from(buildNamedTestFont()));
        }
    });
    const { driver, profileDir } = await setup();
    const run = script => driver.executeScript(script);
    const scan = async () => {
        await run("document.getElementById('scan-custom-axes').click()");
        const status = () => run("return document.getElementById('axis-scan-status').textContent");
        await driver.wait(async () => (await status()).startsWith('Scan complete'), 8000);
        return status();
    };
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const base = 'http://127.0.0.1:' + server.address().port;
        const file = 'GuardianTextEgyptian-Medium.woff2.woff2';
        const url = base + '/' + file + '?v=123';
        const css = `@font-face {font-family:"GuardianTextEgyptian m";font-weight:500;src:url("${url}");}
            @font-face {font-family:Alternate;src:url("${url}"),url("${base}/valid.ttf");}`;
        await openPopup(driver);
        const settings = await popupExec(driver, `return browser.storage.local.set({
            affoCustomFontsCss:${JSON.stringify(css)}
        }).then(()=>browser.runtime.getURL('options.html')+'#axis-overrides')`);
        await closePopup(driver);
        await driver.get(settings);
        const waitFamily = name => driver.wait(() => run(`return Array.from(document.querySelectorAll('#axis-family option'))
            .some(option=>option.value===${JSON.stringify(name)})`), 5000);
        await waitFamily('Alternate');
        assert.match(await scan(), /1 verified · 1 incomplete · 6 skipped/);
        const failure = await run(`const container = document.getElementById('axis-scan-failures');
            const row = container.querySelector('.scan-failure');
            const summary = row.querySelector('summary');
            const visible = !!summary.offsetHeight;
            const hidden = !row.querySelector('code').offsetHeight;
            summary.click();
            return { visible, hidden, count:container.querySelectorAll('.scan-failure').length,
                label:row.textContent, filename:summary.textContent, url:row.querySelector('code').innerText };`);
        assert.equal(failure.count, 1);
        assert.ok(failure.visible && failure.hidden, JSON.stringify(failure));
        assert.match(failure.label, /GuardianTextEgyptian m · 500 normal · HTTP 403/);
        assert.equal(failure.filename, file);
        assert.equal(failure.url, url);
        const broken = css + '@font-face {font-family:BadData;font-style:italic;src:url("data:font/woff2;base64,!bad!");}';
        const replace = async text => {
            await run(`return browser.storage.local.set({ affoCustomFontsCss:${JSON.stringify(text)} })`);
            await driver.wait(() => run(`return browser.runtime.sendMessage({type:'affoCatalog'}).then(entries =>
                entries.some(entry=>entry.name==='BadData')===${text === broken})`), 5000);
        };
        await replace(broken);
        assert.match(await scan(), /2 incomplete/);
        const multiple = await run(`const group = document.querySelector('#axis-scan-failures > details');
            const closed = !group.open;
            group.querySelector('summary').click();
            return { closed, text:group.textContent, expanded:group.open };`);
        assert.ok(multiple.closed && multiple.expanded);
        assert.match(multiple.text, /Show 2 failures/);
        assert.match(multiple.text, /BadData · 400 italic · Invalid font · Embedded font/);
        assert.doesNotMatch(multiple.text, /base64|!bad!/);
        repaired = true;
        await replace(css);
        assert.doesNotMatch(await scan(), /incomplete/);
        assert.equal(await run("return document.getElementById('axis-scan-failures').childElementCount"), 0);
    } finally {
        server.closeAllConnections();
        server.close();
        await teardown(driver, profileDir);
    }
});
