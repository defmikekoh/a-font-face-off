/* global document */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

test('inline TMI applies, leaves equivalent CSS intact, and recovers damaged styles and dynamic text', { timeout: 90000 }, async () => {
    const server = http.createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>Inline TMI</title><style>body{font:16px serif}p:nth-child(3n){font-weight:700}</style><main>' +
            Array.from({ length: 500 }, (_, i) => `<p id="p${i}">Readable paragraph ${i} with sufficient content for the TMI classifier.</p>`).join('') + '</main>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let driver, profileDir;
    try {
        ({ driver, profileDir } = await setup());
        const url = `http://127.0.0.1:${server.address().port}/`;
        await driver.get(url);
        await openPopup(driver);
        await popupExec(driver, `return browser.storage.local.set({
            affoInlineApplyDomains: ['127.0.0.1'],
            affoApplyMap: {'127.0.0.1': {serif: {fontName: 'Georgia', fontSource: 'local',
                fontColor: '#ff0000', fontSizeScale: 125, fontOpticalSizing: 'none', variableAxes: {wght: 450, wdth: 90}}}}
        }).then(() => true);`);
        await closePopup(driver);
        await driver.get(url);
        await driver.wait(async () => driver.executeScript("return document.querySelectorAll('p[data-affo-protected]').length === 500 && document.getElementById('p499').style.fontSize === '20px'"), 25000);
        assert.equal(await driver.executeScript("return document.getElementById('p2').style.fontWeight"), '700');
        assert.equal(await driver.executeScript("return document.getElementById('p0').style.color"), 'rgb(255, 0, 0)');
        assert.equal(await driver.executeScript("return getComputedStyle(document.getElementById('p0')).fontOpticalSizing"), 'none');
        // Real browser CSSOM normalization must not trigger writes on focus or polling.
        await driver.executeScript(`window.inlineWrites = 0;
            window.inlineObserver = new MutationObserver(records => { window.inlineWrites += records.length; });
            window.inlineObserver.observe(document.querySelector('main'), {subtree:true, attributes:true, attributeFilter:['style']});
            window.dispatchEvent(new Event('focus'));`);
        await driver.sleep(3500);
        assert.equal(await driver.executeScript('return window.inlineWrites'), 0, 'Intact recovery and polling must not rewrite normalized values');
        await driver.executeScript(`window.inlineObserver.disconnect();
            const p = document.getElementById('p499');
            p.style.removeProperty('font-family');
            p.style.removeProperty('color');
            p.style.setProperty('font-variation-settings', '"wght" 100', 'important');
            p.removeAttribute('data-affo-protected');
            window.dispatchEvent(new Event('focus'));`);
        await driver.wait(async () => driver.executeScript(`const p = document.getElementById('p499'); return p.hasAttribute('data-affo-protected') && p.style.color === 'rgb(255, 0, 0)' && p.style.fontFamily.includes('Georgia') && p.style.fontVariationSettings.includes('450');`), 15000);
        // Size-only damage must survive the typography verification shortcut.
        await driver.executeScript(`document.getElementById('p499').style.fontSize = '9px';
            window.dispatchEvent(new Event('focus'));`);
        await driver.wait(async () => driver.executeScript("return document.getElementById('p499').style.fontSize === '20px'"), 15000);
        await driver.executeScript(`const p = document.createElement('p'); p.id = 'added'; p.textContent = 'Dynamic readable text should be classified, protected and scaled after insertion.'; document.querySelector('main').append(p);`);
        await driver.wait(async () => driver.executeScript("const p = document.getElementById('added'); return p.getAttribute('data-affo-font-type') === 'serif' && p.hasAttribute('data-affo-protected') && p.style.fontSize === '20px';"), 15000);
    } finally {
        await teardown(driver, profileDir);
        await new Promise(resolve => server.close(resolve));
    }
});

test('three inline types batch initial and multi-root dynamic application with scaling', { timeout: 90000 }, async () => {
    const types = ['serif', 'sans', 'mono'];
    function section(id) {
        return `<section id="${id}"><h2>Heading remains site typography</h2>` +
            Array.from({ length: 90 }, (_, i) => `<p style="font-family:${['serif', 'sans-serif', 'monospace'][i % 3]};font-weight:${i % 5 === 0 ? 700 : 400}">Readable paragraph ${i} with enough content for family classification.</p>`).join('') + '</section>';
    }
    const server = http.createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>Three inline types</title><style>body{font-size:16px}</style><main>' + section('first') + section('second') + '</main>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let driver, profileDir;
    try {
        ({ driver, profileDir } = await setup());
        const url = `http://127.0.0.1:${server.address().port}/`;
        await driver.get(url);
        await openPopup(driver);
        const entry = Object.fromEntries(types.map((type, i) => [type, {
            fontName: ['Georgia', 'Arial', 'Courier New'][i], fontSource: 'local',
            fontColor: '#ff0000', fontSizeScale: 125, variableAxes: { wght: 450 },
        }]));
        await popupExec(driver, `return browser.storage.local.set(${JSON.stringify({ affoInlineApplyDomains: ['127.0.0.1'], affoApplyMap: { '127.0.0.1': entry } })}).then(() => true);`);
        await closePopup(driver);
        await driver.get(url);
        async function waitForTypes(total) {
            await driver.wait(async () => driver.executeScript(function (expected) {
                const paragraphs = [...document.querySelectorAll('p')];
                return paragraphs.length === expected && paragraphs.every(p => p.hasAttribute('data-affo-protected') && p.style.fontSize === '20px' && p.style.color === 'rgb(255, 0, 0)');
            }, total), 25000);
            assert.deepEqual(await driver.executeScript("return ['serif','sans','mono'].map(type => document.querySelectorAll('p[data-affo-font-type=\"'+type+'\"]').length)"), [total / 3, total / 3, total / 3]);
            assert.equal(await driver.executeScript("return [...document.querySelectorAll('p[data-affo-was-bold]')].every(p=>p.style.fontWeight==='700')"), true);
        }
        await waitForTypes(180);
        await driver.executeScript(function (html) { document.querySelector('main').insertAdjacentHTML('beforeend', html); }, section('third') + section('fourth'));
        await waitForTypes(360);
        await driver.executeScript(`window.changedInlineStyles = 0;
            new MutationObserver(records => { window.changedInlineStyles += records.length; }).observe(document.querySelector('main'), {subtree:true, attributes:true, attributeFilter:['style']});
            window.dispatchEvent(new Event('focus'));`);
        await driver.sleep(3000);
        assert.equal(await driver.executeScript('return window.changedInlineStyles'), 0);
    } finally {
        await teardown(driver, profileDir);
        await new Promise(resolve => server.close(resolve));
    }
});

test('inline Body Contact preserves bold axes, repairs damage and handles scaling alone', async () => {
    const server = http.createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><style>body{font:20px Arial}h2{font-size:30px}</style>
            <main><h2>Heading</h2><p>Sample <strong>Initial bold text</strong></p>
            <a href="#">Link</a><nav><b>Navigation</b></nav>
            <div data-affo-guard><strong>Protected text</strong></div></main>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let driver, profileDir;
    try {
        ({ driver, profileDir } = await setup());
        const url = `http://127.0.0.1:${server.address().port}/`;
        const page = script => driver.executeScript(script);
        const apply = async body => {
            await openPopup(driver);
            await popupExec(driver, `return browser.storage.local.set(${JSON.stringify({
                affoInlineApplyDomains: ['127.0.0.1'], affoApplyMap: { '127.0.0.1': { body } },
            })}).then(() => true)`);
            await closePopup(driver);
        };
        await driver.get(url);
        await apply({ fontName: 'Georgia', fontSource: 'local', variableAxes: { wght: 450, wdth: 95 },
            fontColor: '#aabbcc', fontSizeScale: 110 });
        await driver.get(url);
        await driver.wait(() => page("return document.querySelector('p').style.fontSize === '22px'"), 10000,
            'Body Contact should scale prose by 110%');
        const headingSize = () => page("return getComputedStyle(document.querySelector('h2')).fontSize");
        assert.equal(await headingSize(), '30px', 'Headings keep their original size');
        assert.equal(await page("return document.querySelector('strong').style.fontWeight"), '700');
        assert.equal(await page("return document.querySelector('a').style.color"), '');
        assert.equal(await page("return document.querySelector('nav b').style.fontWeight"), '');
        assert.equal(await page("return document.querySelector('[data-affo-guard] strong').style.fontWeight"), '');
        await page("document.querySelector('main').insertAdjacentHTML('beforeend','<b id=added>New bold text in the feed</b>')");
        await driver.wait(() => page("return document.querySelector('#added').style.fontSize === '22px'"), 10000,
            'Dynamic prose should receive the same scale');
        assert.equal(await page("return document.querySelector('#added').style.fontWeight"), '700');
        await page(`
            document.querySelector('#added').style.removeProperty('color');
            document.querySelector('strong').style.setProperty('font-variation-settings', '"wght" 100', 'important');
            document.querySelector('p').style.fontSize = '5px';
            window.dispatchEvent(new Event('focus'));`);
        await driver.wait(() => page(`return document.querySelector('p').style.fontSize === '22px' &&
            document.querySelector('strong').style.fontVariationSettings.includes('700') &&
            document.querySelector('#added').style.color === 'rgb(170, 187, 204)'`), 10000,
            'Focus should repair prose size, bold axes and dynamic text color');
        assert.match(await page("return document.querySelector('strong').style.fontVariationSettings"), /wdth.*95/);
        assert.equal(await page("return document.querySelector('#added').style.fontWeight"), '700');
        await apply({ fontSizeScale: 125 });
        await driver.wait(() => page(`return document.querySelector('p').style.fontSize === '25px' &&
            !document.querySelector('strong').style.fontWeight && !document.querySelector('#added').style.color`), 10000,
            'Scale-only edits should use the original prose size and retire typography overrides');
        assert.equal(await headingSize(), '30px');
    } finally {
        await teardown(driver, profileDir);
        await new Promise(resolve => server.close(resolve));
    }
});

test('X defaults to FontFace-only and can opt into Inline Apply independently', async () => {
    const { driver, profileDir } = await setup();
    try {
        await openPopup(driver);
        assert.equal(await popupExec(driver, "return shouldUseInlineApply('x.com');"), false);
        const options = await popupExec(driver, "return browser.runtime.getURL('options.html');");
        await closePopup(driver);
        await driver.get(options);
        await driver.wait(() => driver.executeScript("return document.getElementById('ff-only-domains').value === 'x.com'"), 5000);
        assert.equal(await driver.executeScript("return document.getElementById('inline-domains').value"), '');
        await driver.executeScript("document.getElementById('inline-domains').value = 'x.com'; document.getElementById('save-inline').click();");
        const saved = () => driver.executeAsyncScript(`
            const done = arguments[0];
            browser.storage.local.get('affoInlineApplyDomains').then(data => done(data.affoInlineApplyDomains));
        `);
        await driver.wait(async () => (await saved())?.includes('x.com'), 5000);
        await driver.navigate().refresh();
        await driver.wait(() => driver.executeScript("return document.getElementById('inline-domains').value === 'x.com'"), 5000);
        await driver.executeScript("document.getElementById('reset-inline').click();");
        await driver.wait(async () => (await saved())?.length === 0, 5000);
        assert.equal(await driver.executeScript("return document.getElementById('ff-only-domains').value"), 'x.com');
    } finally {
        await teardown(driver, profileDir);
    }
});
