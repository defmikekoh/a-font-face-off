const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

test('LC, TMI and Body Contact override layered prose, update in place and restore nested text', { timeout: 90000 }, async () => {
    const server = http.createServer((_, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><style>
            @layer publisher {
                #story p { font-family: Arial !important; font-size: 16px !important; line-height: 24px !important }
            }
            </style><article id="story"><h2 style="font-family:Arial">Title</h2>
            <p>Article text <a href="#"><u>linked text</u></a> <span style="font-family:Georgia">other family</span></p>
            <nav><p>Navigation</p></nav><div data-affo-guard><p>Guarded</p></div></article>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let driver, profileDir;
    try {
        ({ driver, profileDir } = await setup());
        const url = 'http://127.0.0.1:' + server.address().port + '/';
        await driver.get(url);
        async function seed(values) {
            await openPopup(driver);
            await popupExec(driver, 'return browser.storage.local.set(' + JSON.stringify(values) + ').then(() => true)');
            await closePopup(driver);
        }
        const read = () => driver.executeScript(`
            return ['p','a','u','span','h2','nav p','[data-affo-guard] p'].map(selector => {
                const css = getComputedStyle(document.querySelector(selector));
                return [css.fontFamily.split(',')[0].replace(/"/g, ''), css.fontSize, css.lineHeight];
            });
        `);
        const original = await read();
        const cases = [
            { sizing: { fontSize: 22 }, size: 22 },
            { sizing: { fontSize: 24 }, size: 24, liveEdit: true },
            { sizing: { fontSizeScale: 125 }, size: 20 },
        ];
        for (const inline of [false, true]) {
            for (const mode of ['line', 'sans', 'body']) {
                for (const { sizing, size, liveEdit } of cases) {
                    const target = { fontName: 'Verdana', fontSource: 'local', lineHeight: 1.5, ...sizing };
                    const entry = mode === 'line' ? { lineChange: [{ source: 'Arial', target }] } : { [mode]: target };
                    await seed({ affoApplyMap: { '127.0.0.1': entry }, affoInlineApplyDomains: inline ? ['127.0.0.1'] : [] });
                    if (!liveEdit) await driver.get(url);
                    const expected = ['Verdana', size + 'px', size * 1.5 + 'px'];
                    await driver.wait(async () => (await read()).slice(0, 3).every(row => row.join() === expected.join()),
                        10000, mode + ' inline=' + inline + ' size=' + size);
                    const rows = await read();
                    assert.equal(rows[3][0], mode === 'body' && inline ? 'Verdana' : 'Georgia');
                    assert.equal(rows[4][0], 'Arial');
                    assert.deepEqual(rows.slice(5), original.slice(5));
                }
                await seed({ affoApplyMap: {} });
                await driver.wait(async () => JSON.stringify(await read()) === JSON.stringify(original), 10000, 'restore ' + mode);
            }
        }
    } finally {
        server.close();
        if (driver) await teardown(driver, profileDir);
    }
});
