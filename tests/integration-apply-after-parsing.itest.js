const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

let driver;
let profileDir;
let server;
let url;
const host = '127.0.0.1';

// A shared browser and local HTTP server are used, but each startup case calls
// seed() before navigation. The options case clears and then writes its own
// settings, so tests do not depend on prior storage values.
describe('Apply After Parsing saved-font startup', { concurrency: false }, () => {
    before(async () => {
        server = http.createServer((req, res) => {
            if (req.url === '/slow.js') {
                res.setHeader('Content-Type', 'text/javascript');
                setTimeout(() => res.end('/* parser released */'), 2000);
                return;
            }
            res.setHeader('Content-Type', 'text/html');
            res.end(`<!doctype html><html><head><style>p { font-family: Arial, sans-serif }</style></head><body>
                <p id="early">This article paragraph is available while the remainder of the document is still loading.</p>
                <script>
                window.earlyApplied = false;
                const timer = setInterval(() => {
                    if (document.readyState === 'loading' && document.querySelector('style[id^="a-font-face-off-style-"]')) {
                        window.earlyApplied = true;
                    }
                }, 10);
                document.addEventListener('DOMContentLoaded', () => clearInterval(timer));
                </script>
                <p id="initially-empty"></p>
                <script src="/slow.js"></script>
                <script>document.getElementById('initially-empty').textContent = 'Late prose';</script>
                <p id="late">This later article paragraph must also receive its configured reading font.</p>
                </body></html>`);
        });
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, host, resolve);
        });
        url = `http://${host}:${server.address().port}/`;
        ({ driver, profileDir } = await setup());
    });

    after(async () => {
        await teardown(driver, profileDir);
        if (server) await new Promise(resolve => server.close(resolve));
    });

    async function seed(type, afterParsing, wait = [], inline = []) {
        await openPopup(driver);
        await popupExec(driver, `return browser.storage.local.set(${JSON.stringify({
            affoApplyAfterParsingDomains: afterParsing,
            affoInlineApplyDomains: inline,
            affoWaitForItDomains: wait,
            affoApplyMap: { [host]: { [type]: { fontName: 'Georgia', fontSource: 'local', variableAxes: {} } } }
        })}).then(() => true);`);
        await closePopup(driver);
    }

    for (const type of ['body', 'sans']) {
        it(`restores ${type} before parsing finishes and covers later content`, async () => {
            await seed(type, []);
            await driver.get(url);
            assert.equal(await driver.executeScript('return window.earlyApplied'), true);
            await driver.wait(async () => driver.executeScript(
                "return getComputedStyle(document.getElementById('late')).fontFamily.includes('Georgia')"
            ), 5000);
        });
    }

    for (const type of ['body', 'sans']) {
        it(`inline ${type} covers prose populated after the early pass`, async () => {
            await seed(type, [], [], [host]);
            await driver.get(url);
            await driver.wait(() => driver.executeScript(`
                return ['early', 'initially-empty', 'late'].every(id =>
                    document.getElementById(id).style.fontFamily.includes('Georgia'));
            `), 5000);
        });
    }

    it('listed domains wait until parsing finishes', async () => {
        await seed('body', [host]);
        await driver.get(url);
        assert.equal(await driver.executeScript('return window.earlyApplied'), false);
        await driver.wait(async () => driver.executeScript(
            "return !!document.getElementById('a-font-face-off-style-body')"
        ), 5000);
    });

    it('Wait For It suppresses early and automatic application on overlap', async () => {
        await seed('body', [host], [host]);
        await driver.get(url);
        assert.equal(await driver.executeScript('return window.earlyApplied'), false);
        assert.equal(await driver.executeScript(
            "return !!document.querySelector('style[id^=\"a-font-face-off-style-\"]')"
        ), false);
    });
    it('options default empty, save exclusions, reset, and resolve Wait For It conflicts', async () => {
        await openPopup(driver);
        const optionsUrl = await popupExec(driver, "return browser.runtime.getURL('options.html');");
        await popupExec(driver, "return browser.storage.local.remove(['affoApplyAfterParsingDomains', 'affoWaitForItDomains']).then(() => true);");
        await closePopup(driver);
        await driver.get(optionsUrl);
        await driver.wait(async () => driver.executeScript(
            "return document.getElementById('apply-after-parsing-domains')?.value === ''"
        ), 5000);
        await driver.executeScript("document.getElementById('apply-after-parsing-domains').value = 'www.tomsguide.com'; document.getElementById('save-apply-after-parsing').click();");
        await driver.wait(async () => driver.executeAsyncScript(
            "const done = arguments[arguments.length - 1]; browser.storage.local.get('affoApplyAfterParsingDomains').then(d => done(d.affoApplyAfterParsingDomains?.includes('www.tomsguide.com')));"
        ), 5000);
        await driver.executeScript("document.getElementById('waitforit-domains').value = 'www.tomsguide.com'; document.getElementById('save-waitforit').click();");
        await driver.wait(async () => driver.executeScript(
            "return document.getElementById('apply-after-parsing-domains').value === ''"
        ), 5000);
        await driver.executeScript("document.getElementById('apply-after-parsing-domains').value = 'www.tomsguide.com'; document.getElementById('save-apply-after-parsing').click();");
        await driver.wait(async () => driver.executeScript(
            "return document.getElementById('waitforit-domains').value === ''"
        ), 5000);
        await driver.executeScript("document.getElementById('reset-apply-after-parsing').click();");
        await driver.wait(async () => driver.executeAsyncScript(
            "const done = arguments[arguments.length - 1]; browser.storage.local.get('affoApplyAfterParsingDomains').then(d => done(d.affoApplyAfterParsingDomains?.length === 0 && document.getElementById('apply-after-parsing-domains').value === ''));"
        ), 5000);
    });
});
