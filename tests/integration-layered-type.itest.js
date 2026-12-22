const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

test('LC, TMI and Body Contact override layered prose, update in place and restore nested text', { timeout: 90000 }, async () => {
    const server = http.createServer((_, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><style>
            @layer publisher {
                #story p u { font-family: Arial !important }
                #story p, #story p a.direct, #story .run, #story .standalone { font-family: Arial !important; font-size: 16px !important; line-height: 24px !important }
            }
            article { font: 17px/25px Arial }
            .caption, .wp-caption-text, figcaption, .katex { font: 14px/18px Arial }
            </style><article id="story"><h2 style="font-family:Arial">Title</h2>
            <p>Article text <a href="#"><u>linked text</u></a> <span style="font-family:Georgia">other family</span><span class="run">Nested</span><a class="direct" href="#">Direct</a></p>
            <div class="standalone">Standalone text</div><nav><p>Navigation</p></nav><div data-affo-guard><p>Guarded</p></div><figure><figcaption><a>Photo</a></figcaption></figure>
            <p class="wp-caption-text">Credit <em>photographer</em></p>
            <div class="caption"><span>Caption</span></div>
            <div class="pencraft"><div><div id="gift-label">Send the gift of Monday Morning Economist</div></div>
                <a id="gift-action" href="/subscribe?gift=true&amp;utm_source=holiday-gifting-header">Send a gift</a></div>
            <p class="button-wrapper" data-attrs='{"text":"Leave a comment"}'><a class="button primary" href="/p/story/comments"><span>Leave a comment</span></a></p>
            <p>Math <math><mtext>formula</mtext><msup><mi>x</mi><mn>2</mn></msup></math> <span class="katex"><span>Equation</span></span></p>
            <div class="content-body">Direct prose<h2>Inherited heading <a>link</a></h2><div role="heading">Section</div>More prose</div>
            <section class="related-stories"><h4><a>Another story</a></h4></section></article>`);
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
            return ['p','a','u','span','h2','nav p','[data-affo-guard] p','.run','.standalone','a.direct',
                'figcaption a','.wp-caption-text em','.caption span','mtext','math mn','.katex span','h4 a','.content-body h2','.content-body h2 a','[role=heading]',
                '#gift-label','#gift-action','.button-wrapper','.button-wrapper a','.button-wrapper span'].map(selector => {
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
                    // A retired setting must not force inline writes or override the Georgia span.
                    await seed({ affoAggressiveDomains: ['127.0.0.1'], affoApplyMap: { '127.0.0.1': entry }, affoInlineApplyDomains: inline ? ['127.0.0.1'] : [] });
                    if (!liveEdit) await driver.get(url);
                    const expected = ['Verdana', size + 'px', size * 1.5 + 'px'];
                    await driver.wait(async () => (await read()).slice(0, 3).every(row => row.join() === expected.join()),
                        10000, mode + ' inline=' + inline + ' size=' + size);
                    const rows = await read();
                    if (mode === 'line') {
                        assert.equal(await driver.executeScript("return getComputedStyle(document.querySelector('.content-body')).fontFamily"), 'Verdana');
                    }
                    assert.equal(rows[3][0], mode === 'body' && inline ? 'Verdana' : 'Georgia');
                    assert.equal(rows[4][0], 'Arial');
                    assert.deepEqual(rows.slice(5, 7), original.slice(5, 7));
                    assert.deepEqual(rows.slice(10), original.slice(10), mode + ' exclusions, inline=' + inline + ' size=' + size);
                    assert.deepEqual(rows[7], expected);
                    assert.deepEqual(rows[9], expected);
                    if (mode === 'sans') assert.deepEqual(rows[8], expected);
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
