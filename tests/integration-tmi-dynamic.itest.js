const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

// Controlled fixture served over local HTTP. Content scripts match http://*/*,
// so 127.0.0.1 gets the extension injected (data:/file: URLs would not). This
// lets us exercise Third Man In marking — including the incremental, scoped
// marking of dynamically added DOM — without depending on a live external SPA.
const FIXTURE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>AFFO TMI fixture</title>
  <style>
    .serif-text { font-family: Georgia, "Times New Roman", serif; }
    .sans-text { font-family: Arial, Helvetica, sans-serif; }
    .site-overlay { position: fixed; inset: 1rem; }
  </style>
</head>
<body>
  <nav id="site-nav">
    <span id="nav-text" class="sans-text">Navigation text should retain the website typography.</span>
  </nav>
  <main id="content">
    <p id="s1" class="serif-text">Initial serif paragraph with more than enough text to qualify as body content.</p>
    <p id="n1" class="sans-text">Initial sans paragraph with more than enough text to qualify as body content.</p>
    <div id="story-dropcap-container" data-dropcap>
      <p id="story-dropcap-first" class="serif-text" data-has-dropcap>First article paragraph with a site-styled drop cap and enough text to qualify.</p>
      <p id="story-dropcap-second" class="serif-text">Second article paragraph proves this is a story container rather than a drop-cap glyph.</p>
    </div>
    <div id="single-dropcap-wrapper" data-dropcap>
      <p id="single-dropcap-text" class="serif-text">A dedicated single-paragraph drop-cap wrapper should remain protected.</p>
    </div>
    <div id="dedicated-dropcap" data-dropcap>
      <span id="dedicated-dropcap-glyph" class="serif-text">A</span>
    </div>
  </main>
  <article id="comment-article">
    <footer id="entry-footer">
      <section id="comments">
        <p id="comment-text" class="serif-text">Article footer comment prose should receive the configured reading font.</p>
      </section>
    </footer>
  </article>
  <footer id="site-footer">
    <p id="site-footer-text" class="sans-text">Page footer chrome should retain the website typography.</p>
  </footer>
  <form id="composer">
    <p id="composer-text" class="sans-text">Composer text should retain the website typography.</p>
  </form>
  <section id="fixed-overlay" class="site-overlay">
    <div>
      <p id="fixed-overlay-text" class="sans-text">Fixed overlay text should retain the website typography and size.</p>
    </div>
  </section>
</body>
</html>`;

let driver;
let profileDir;
let server;
let baseUrl;
const ORIGIN = '127.0.0.1';

function startFixtureServer() {
    return new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(FIXTURE_HTML);
        });
        srv.listen(0, ORIGIN, () => {
            const { port } = srv.address();
            resolve({ srv, url: `http://${ORIGIN}:${port}/` });
        });
    });
}

async function writeExtensionStorage(values) {
    await openPopup(driver);
    await popupExec(driver, `
        return browser.storage.local.set(${JSON.stringify(values)}).then(() => true);
    `);
    await closePopup(driver);
    await driver.sleep(300);
}

async function getMarker(id) {
    return driver.executeScript(
        `return document.getElementById(${JSON.stringify(id)})?.getAttribute('data-affo-font-type') || null;`
    );
}

describe('TMI dynamic-content incremental marking', { concurrency: false }, () => {
    before(async () => {
        const fixture = await startFixtureServer();
        server = fixture.srv;
        baseUrl = fixture.url;
        const ctx = await setup();
        driver = ctx.driver;
        profileDir = ctx.profileDir;
    });

    after(async () => {
        await teardown(driver, profileDir);
        if (server) await new Promise((resolve) => server.close(resolve));
    });

    it('marks serif/sans content present at page load', async () => {
        await driver.get(baseUrl);
        await driver.sleep(1500);

        // Seed a Third Man In config for this origin, then reload so the
        // content script applies it via its page-init reapply path.
        await writeExtensionStorage({
            affoApplyMap: {
                [ORIGIN]: {
                    serif: { fontName: 'Lora', variableAxes: {} },
                    sans: { fontName: 'Sora', fontSize: 20, variableAxes: {} }
                }
            }
        });

        await driver.get(baseUrl);
        await driver.sleep(2500); // allow the chunked walker to finish

        assert.equal(await getMarker('s1'), 'serif', 'initial serif paragraph should be marked serif');
        assert.equal(await getMarker('n1'), 'sans', 'initial sans paragraph should be marked sans');
        assert.equal(await getMarker('story-dropcap-first'), 'serif',
            'first paragraph in a structural drop-cap story container should be marked serif');
        assert.equal(await getMarker('story-dropcap-second'), 'serif',
            'later paragraphs in a structural drop-cap story container should be marked serif');
        assert.equal(await getMarker('comment-text'), 'serif',
            'comment prose nested in an article footer should be marked serif');
        assert.equal(await getMarker('site-footer-text'), null,
            'text nested in a page footer should not be marked');
        assert.equal(await getMarker('single-dropcap-text'), null,
            'a single-paragraph drop-cap wrapper should remain protected');
        assert.equal(await getMarker('dedicated-dropcap-glyph'), null,
            'a dedicated drop-cap glyph should remain protected');
        assert.equal(await getMarker('fixed-overlay-text'), null,
            'text nested below a fixed-position UI ancestor should not be marked');
        assert.equal(await getMarker('nav-text'), null,
            'text nested below a navigation landmark should not be marked');
        assert.equal(await getMarker('composer-text'), null,
            'text nested below a form should not be marked');

        const overlayTypography = await driver.executeScript(`
            const cs = getComputedStyle(document.getElementById('fixed-overlay-text'));
            return { fontFamily: cs.fontFamily, fontSize: cs.fontSize };
        `);
        assert.match(overlayTypography.fontFamily, /Arial/i,
            'fixed overlay text should retain the website font family');
        assert.equal(overlayTypography.fontSize, '16px',
            'fixed overlay text should retain the website font size');

        const storyTypography = await driver.executeScript(`
            return getComputedStyle(document.getElementById('story-dropcap-second')).fontFamily;
        `);
        assert.match(storyTypography, /Lora/i,
            'TMI CSS should not exclude marked paragraphs below a structural drop-cap container');
    });

    it('incrementally marks dynamically added content via the unified observer', async () => {
        // Inject (a) a direct text-owning serif paragraph and (b) a wrapper div
        // containing a nested sans paragraph. The wrapper exercises the scoped
        // walker's subtree descent (the added root itself owns no text).
        await driver.executeScript(`
            const main = document.getElementById('content');

            const serif = document.createElement('p');
            serif.id = 'dyn-serif';
            serif.className = 'serif-text';
            serif.textContent = 'Dynamically added serif paragraph with sufficient text length to qualify.';
            main.appendChild(serif);

            const wrapper = document.createElement('div');
            wrapper.id = 'dyn-wrapper';
            const sans = document.createElement('p');
            sans.id = 'dyn-sans';
            sans.className = 'sans-text';
            sans.textContent = 'Dynamically added sans paragraph with sufficient text length to qualify.';
            wrapper.appendChild(sans);
            main.appendChild(wrapper);

            const fixedOverlay = document.createElement('section');
            fixedOverlay.id = 'dyn-fixed-overlay';
            fixedOverlay.className = 'site-overlay';
            const fixedText = document.createElement('p');
            fixedText.id = 'dyn-fixed-text';
            fixedText.className = 'sans-text';
            fixedText.textContent = 'Dynamically added fixed overlay text should not be marked.';
            fixedOverlay.appendChild(fixedText);
            document.body.appendChild(fixedOverlay);

            const dynamicNav = document.createElement('span');
            dynamicNav.id = 'dyn-nav-text';
            dynamicNav.className = 'sans-text';
            dynamicNav.textContent = 'Dynamically added navigation text should not be marked.';
            document.getElementById('site-nav').appendChild(dynamicNav);

            const dynamicComment = document.createElement('p');
            dynamicComment.id = 'dyn-comment-text';
            dynamicComment.className = 'serif-text';
            dynamicComment.textContent = 'Dynamically added article footer comment prose should be marked.';
            document.getElementById('comments').appendChild(dynamicComment);

            const dynamicSiteFooter = document.createElement('p');
            dynamicSiteFooter.id = 'dyn-site-footer-text';
            dynamicSiteFooter.className = 'sans-text';
            dynamicSiteFooter.textContent = 'Dynamically added page footer chrome should not be marked.';
            document.getElementById('site-footer').appendChild(dynamicSiteFooter);
        `);

        // The shared observer debounces ~250ms before scoped-marking the added
        // subtrees; poll until the new serif node picks up its marker.
        await driver.wait(async () => (await getMarker('dyn-serif')) === 'serif',
            5000, 'dynamically added serif content should be marked by the shared observer');

        assert.equal(await getMarker('dyn-serif'), 'serif', 'dynamic serif paragraph should be marked serif');
        assert.equal(await getMarker('dyn-sans'), 'sans', 'nested dynamic sans paragraph should be marked sans');
        assert.equal(await getMarker('dyn-fixed-text'), null,
            'dynamic text below a fixed-position UI ancestor should not be marked');
        assert.equal(await getMarker('dyn-nav-text'), null,
            'dynamic text below a navigation landmark should not be marked');
        assert.equal(await getMarker('dyn-comment-text'), 'serif',
            'dynamic comment prose nested in an article footer should be marked serif');
        assert.equal(await getMarker('dyn-site-footer-text'), null,
            'dynamic text below a page footer should not be marked');
    });

    it('scales only newly added roots during dynamic body updates', async () => {
        await writeExtensionStorage({
            affoApplyMap: {
                [ORIGIN]: {
                    body: { fontSizeScale: 110, variableAxes: {} }
                }
            }
        });

        await driver.get(baseUrl);
        await driver.wait(async () => driver.executeScript(
            `return document.getElementById('s1')?.hasAttribute('data-affo-scaled-font-size-body') || false;`
        ), 5000, 'initial body scale should be applied');

        const initialTypography = await driver.executeScript(`
            const initial = document.getElementById('s1');
            const nav = document.getElementById('nav-text');
            const composer = document.getElementById('composer-text');
            return {
                initialSize: getComputedStyle(initial).fontSize,
                navScaled: nav.hasAttribute('data-affo-scaled-font-size-body'),
                composerScaled: composer.hasAttribute('data-affo-scaled-font-size-body')
            };
        `);
        assert.ok(Math.abs(parseFloat(initialTypography.initialSize) - 17.6) < 0.05,
            `initial body size should be approximately 17.6px, got ${initialTypography.initialSize}`);
        assert.equal(initialTypography.navScaled, false, 'body scaling should exclude navigation subtrees');
        assert.equal(initialTypography.composerScaled, false, 'body scaling should exclude form subtrees');

        await driver.executeScript(`
            window.__affoExistingScaleStyleMutations = 0;
            window.__affoExistingScaleObserver = new MutationObserver((records) => {
                window.__affoExistingScaleStyleMutations += records.length;
            });
            window.__affoExistingScaleObserver.observe(document.getElementById('s1'), {
                attributes: true,
                attributeFilter: ['style']
            });

            const dynamic = document.createElement('p');
            dynamic.id = 'dyn-scale';
            dynamic.className = 'sans-text';
            dynamic.textContent = 'Dynamically added text should be scaled without rewriting existing text.';
            document.getElementById('content').appendChild(dynamic);
        `);

        await driver.wait(async () => driver.executeScript(
            `return document.getElementById('dyn-scale')?.hasAttribute('data-affo-scaled-font-size-body') || false;`
        ), 5000, 'dynamic body text should be scaled by the shared observer');

        const dynamicTypography = await driver.executeScript(`
            window.__affoExistingScaleObserver.disconnect();
            return {
                dynamicSize: getComputedStyle(document.getElementById('dyn-scale')).fontSize,
                existingStyleMutations: window.__affoExistingScaleStyleMutations
            };
        `);
        assert.ok(Math.abs(parseFloat(dynamicTypography.dynamicSize) - 17.6) < 0.05,
            `dynamic body size should be approximately 17.6px, got ${dynamicTypography.dynamicSize}`);
        assert.equal(dynamicTypography.existingStyleMutations, 0,
            'dynamic scaling should not rewrite existing scaled elements');
    });

    it('edits only the changed TMI panel and keeps live rules after a late page stylesheet', async () => {
        const local = fontName => ({ fontName, fontSource: 'local', letterSpacing: 0, fontWeight: 400 });
        const edit = sans => writeExtensionStorage({
            affoApplyMap: { [ORIGIN]: { serif: local('Georgia'), sans, mono: local('Courier') } }
        });
        await edit(local('Arial'));
        await driver.executeScript(`
            const ids = ['serif', 'sans', 'mono'].map(type => 'a-font-face-off-style-' + type);
            window.panels = ids.map(id => document.getElementById(id));
            window.sheets = window.panels.map(node => node.sheet);
            window.moves = 0;
            new MutationObserver(rs => {
                for (const r of rs) for (const n of r.addedNodes) if (ids.includes(n.id)) window.moves++;
            }).observe(document.head, { childList: true });
        `);
        const updated = { ...local('Verdana'), letterSpacing: 0.05, fontWeight: 600 };
        await edit(updated);
        const state = await driver.executeScript(`
            const css = getComputedStyle(document.getElementById('n1'));
            return { family: css.fontFamily, weight: css.fontWeight, spacing: css.letterSpacing,
                moves: window.moves, retained: panels.every((node, i) => node.isConnected && node.sheet === sheets[i]),
                scaled: document.querySelectorAll('[data-affo-scaled-font-size-body]').length };
        `);
        assert.match(state.family, /Verdana/);
        assert.equal(state.weight, '600');
        assert.ok(Math.abs(parseFloat(state.spacing) - 0.8) < 0.01);
        assert.equal(state.retained, true);
        assert.equal(state.moves, 0);
        assert.equal(state.scaled, 0);
        await driver.executeScript(`
            const style = document.createElement('style');
            style.textContent = '.late { color: red }';
            document.head.append(style);
        `);
        await driver.wait(() => driver.executeScript('return window.moves > 0'), 3000);
        assert.match(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).fontFamily"), /Verdana/);
        await edit({ ...updated, fontColor: '#123456' });
        assert.equal(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).color"), 'rgb(18, 52, 86)');
        await edit(updated);
        assert.notEqual(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).color"), 'rgb(18, 52, 86)');
    });

    it('updates Body declarations in place and cleans up when switching to scaling alone', async () => {
        const apply = body => writeExtensionStorage({ affoApplyMap: { [ORIGIN]: { body } } });
        await apply({ fontName: 'Verdana', fontSource: 'local', lineHeight: 1.4, letterSpacing: 0.04 });
        await driver.executeScript("window.bodySheet = document.getElementById('a-font-face-off-style-body').sheet");
        await apply({ fontName: 'Tahoma', fontSource: 'local', lineHeight: 2, letterSpacing: 0 });
        assert.equal(await driver.executeScript("return bodySheet === document.getElementById('a-font-face-off-style-body').sheet"), true);
        assert.equal(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).lineHeight"), '32px');
        assert.match(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).fontFamily"), /Tahoma/);
        await apply({ fontSizeScale: 125 });
        assert.equal(await driver.executeScript("return !!document.getElementById('a-font-face-off-style-body')"), false);
        assert.equal(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).fontSize"), '20px');
        await writeExtensionStorage({ affoApplyMap: {} });
        assert.equal(await driver.executeScript("return getComputedStyle(document.getElementById('n1')).fontSize"), '16px');
    });

    it('keeps Body exclusions scoped to article decks and their descendants', async () => {
        await writeExtensionStorage({ affoApplyMap: {
            [ORIGIN]: { body: { fontName: 'Verdana', fontSource: 'local' } }
        } });
        const matches = await driver.executeScript(`
            const fixture = document.createElement('section');
            fixture.innerHTML = '<article><header><div data-testid="StorySubTITLE"><span>Deck</span></div>' +
                '<p>Ordinary header prose</p></header><p class="summary">Body prose</p></article>' +
                '<div id="fullBleedHeaderContent"><header><p>Structural deck</p></header></div>';
            const samples = [...fixture.querySelectorAll('[data-testid], span, p')];
            // Give each sample a page font so inheritance cannot mask an exclusion.
            samples.forEach(el => el.classList.add('serif-text'));
            document.body.append(fixture);
            const result = samples.map(el => getComputedStyle(el).fontFamily.includes('Verdana'));
            fixture.remove();
            return result;
        `);
        assert.deepEqual(matches, [false, false, true, true, false]);
        await writeExtensionStorage({ affoApplyMap: {} });
    });

    it('fails open and restores TMI plus toolbar geometry across repeated reloads', async () => {
        const missingFontName = 'AFFO Missing Remote Face';
        await writeExtensionStorage({
            affoApplyMap: {
                [ORIGIN]: {
                    sans: { fontName: missingFontName, variableAxes: {} }
                }
            }
        });

        async function waitForRestoredState(label) {
            await driver.wait(async () => driver.executeScript(`
                const style = document.getElementById('a-font-face-off-style-sans');
                const text = document.getElementById('n1');
                const toolbar = document.getElementById('affo-left-toolbar-iframe');
                return !!(
                    style && style.textContent.includes(${JSON.stringify(missingFontName)}) &&
                    text && text.getAttribute('data-affo-font-type') === 'sans' &&
                    toolbar && toolbar.getBoundingClientRect().height > 0
                );
            `), 8000, label);

            return driver.executeScript(`
                const toolbar = document.getElementById('affo-left-toolbar-iframe');
                return {
                    readyState: document.readyState,
                    fontFamily: getComputedStyle(document.getElementById('n1')).fontFamily,
                    toolbarHeight: toolbar.getBoundingClientRect().height,
                    hasPageFontLink: !!document.querySelector(
                        'link[id^="a-font-face-off-style-"][id$="-link"]'
                    )
                };
            `);
        }

        await driver.get(baseUrl);
        const initial = await waitForRestoredState('Initial fail-open TMI state should apply');
        assert.match(initial.fontFamily, /AFFO Missing Remote Face/i,
            `configured family CSS should apply even when the face is unavailable: ${JSON.stringify(initial)}`);
        assert.ok(initial.toolbarHeight > 0,
            `toolbar should have positive geometry without relying on page load: ${JSON.stringify(initial)}`);
        assert.equal(initial.hasPageFontLink, false,
            'persisted font restore should not add a load-bearing page stylesheet link');

        await driver.navigate().refresh();
        const firstReload = await waitForRestoredState('First reload should restore TMI and toolbar');
        await driver.navigate().refresh();
        const secondReload = await waitForRestoredState('Second reload should restore TMI and toolbar');

        [firstReload, secondReload].forEach((state) => {
            assert.equal(state.readyState, 'complete', `fixture page should finish loading: ${JSON.stringify(state)}`);
            assert.match(state.fontFamily, /AFFO Missing Remote Face/i,
                `configured family CSS should survive repeated reloads: ${JSON.stringify(state)}`);
            assert.ok(state.toolbarHeight > 0,
                `toolbar should survive repeated reloads with positive geometry: ${JSON.stringify(state)}`);
            assert.equal(state.hasPageFontLink, false,
                'repeated reload should not introduce a page stylesheet link');
        });
    });
});
