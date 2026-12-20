const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

test('Line Change updates the line box of paragraphs whose text is nested', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    try {
        await driver.executeScript(`document.body.innerHTML = '<article style="font:20px/1.6 Georgia">' +
            '<p id="nested"><span>Some prose </span><a href="#">linked text</a><em id="matching">italic text</em>' +
            '<em style="font-family:Verdana">different family</em></p></article>'`);
        await openPopup(driver);
        await driver.wait(() => popup("return !!document.querySelector('#line-source button') && !document.querySelector('#line-apply').disabled"), 15000);
        await popup("Array.from(document.querySelectorAll('#line-source button')).find(button => button.textContent === 'Georgia').click()");
        await driver.wait(() => popup("return !document.querySelector('#line-apply').disabled"), 10000);
        await popup("return AFFOLineChangePopup.selectFont({fontName:'Arial',fontSource:'local',lineHeight:1.3})");
        await popup("document.querySelector('#line-apply').click()");
        await driver.wait(() => driver.executeScript("return getComputedStyle(document.querySelector('#nested')).fontFamily === 'Arial'"), 10000, 'Paragraph font was not replaced');
        assert.equal(await driver.executeScript("return getComputedStyle(document.querySelector('#nested')).lineHeight"), '26px');
        assert.equal(await driver.executeScript("return getComputedStyle(document.querySelector('#matching')).lineHeight"), '26px');
        assert.equal(await driver.executeScript("return getComputedStyle(document.querySelector('#nested em:not(#matching)')).fontFamily"), 'Verdana');
        await driver.wait(() => popup("return !!document.querySelector('#line-rules button[aria-label=\"Remove substitution for Georgia\"]')"), 10000);
        await popup("document.querySelector('#line-rules button[aria-label=\"Remove substitution for Georgia\"]').click()");
        await driver.wait(() => driver.executeScript("return getComputedStyle(document.querySelector('#nested')).fontFamily.includes('Georgia')"), 10000, 'Paragraph font was not restored');
        assert.equal(await driver.executeScript("return getComputedStyle(document.querySelector('#nested')).lineHeight"), '32px');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('native popup highlights original families and removes each scoped substitution independently', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    const page = script => driver.executeScript('return ' + script);
    const ready = () => driver.wait(() => popup("return !!document.querySelector('#line-source button:not(:disabled)')"), 15000);
    const marks = () => page("Array.from(CSS.highlights.get('affo-line-change') || [], range => range.startContainer.parentElement.id)");
    const family = id => page(`getComputedStyle(document.getElementById('${id}')).fontFamily`);
    try {
        await driver.executeScript(`document.body.innerHTML =
            '<p id="first" style="font-family:Arial,sans-serif">First</p>' +
            '<p id="fallback" style="font-family:Georgia,Arial,serif">Fallback</p>'`);
        await openPopup(driver);
        await ready();
        await popup("Array.from(document.querySelectorAll('#line-source button')).find(button => button.textContent === 'Arial').click()");
        await ready();
        await popup("document.querySelector('#line-highlight').click()");
        await driver.wait(async () => (await marks()).length > 0, 10000);
        assert.deepEqual(await marks(), ['first']);
        await ready();
        await popup("document.querySelector('#line-apply').click()");
        await driver.wait(async () => await family('first') === 'Georgia', 10000);
        await ready();
        await popup("Array.from(document.querySelectorAll('#line-source button')).find(button => button.textContent === 'Georgia').click()");
        await driver.wait(async () => (await marks()).includes('fallback'), 10000);
        assert.deepEqual(await marks(), ['fallback']);
        await ready();
        await popup("return applyFontConfig('line',{fontName:'Arial',fontSource:'local',fontSize:27}).then(() => document.querySelector('#line-apply').click())");
        await driver.wait(async () => await family('fallback') === 'Arial', 10000);
        assert.equal(await page("getComputedStyle(document.querySelector('#fallback')).fontSize"), '27px');
        await ready();
        const trash = '#line-rules button[aria-label="Remove substitution for Arial"]';
        assert.equal(await popup(`return document.querySelector('${trash}').textContent`), '🗑️');
        await popup(`document.querySelector('${trash}').click()`);
        await driver.wait(async () => (await family('first')).startsWith('Arial,'), 10000);
        assert.equal(await family('fallback'), 'Arial');
        assert.equal(await popup("return document.querySelectorAll('#line-rules li').length"), 1);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('loading a Line Change favorite clears the default Sroulette target and keeps controls active', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    try {
        await driver.executeScript("document.body.innerHTML = '<p style=\"font-family:Arial,sans-serif\">Favorite target</p>'");
        await openPopup(driver);
        await driver.wait(() => popup("return !!document.querySelector('#line-source button') && !document.querySelector('#line-apply').disabled"), 15000);
        await popup(`
            return browser.storage.local.set({
                affoFavorites: { 'Chosen favorite': { fontName: 'Lora', variableAxes: {} } },
                affoFavoritesOrder: ['Chosen favorite'],
                affoSubstackRouletteSerif: ['Chosen favorite']
            });
        `);
        await closePopup(driver);
        await openPopup(driver);
        await driver.wait(() => popup("return document.getElementById('line-font-display').dataset.affoSroulettePool === 'serif' && !document.getElementById('line-apply').disabled"), 15000);
        await popup("document.getElementById('line-apply').click()");
        await driver.wait(() => popup(`
            const apply = document.getElementById('line-apply');
            return apply.disabled && apply.textContent === 'No Sub' &&
                !document.querySelector('#line-source button').disabled;
        `), 10000);
        await popup(`
            document.getElementById('line-in-grip').click();
            document.getElementById('line-load-favorite-bar').click();
        `);
        await driver.wait(() => popup("return document.querySelector('#favorites-popup').classList.contains('visible')"), 5000);
        await popup("document.querySelector('[data-favorite-name=\"Chosen favorite\"]')?.click()");
        await driver.wait(() => popup(`
            return !document.getElementById('favorites-popup').classList.contains('visible') &&
                document.getElementById('line-font-display').textContent === 'Lora' &&
                !document.getElementById('line-font-controls').classList.contains('sroulette-applied');
        `), 10000);
        assert.equal(await popup("return document.getElementById('line-font-size').disabled"), false);
        assert.equal(await popup("return document.getElementById('line-apply').textContent"), 'Replace Sub ↓');
        await popup("document.getElementById('line-apply').click()");
        await driver.wait(() => popup(`
            return getActiveOrigin().then(scope => browser.storage.local.get('affoApplyMap').then(({affoApplyMap}) =>
                affoApplyMap?.[scope]?.lineChange?.[0]?.target?.fontName === 'Lora'));
        `), 10000);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('parameter-only Line Change follows visible text through page edits and restores original sizes', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    const sizes = () => driver.executeScript(`
        return ['story', 'aside-font', 'heading', 'detail'].map(id =>
            getComputedStyle(document.getElementById(id)).fontSize);
    `);
    try {
        await driver.executeScript(`
            document.body.innerHTML = '<article style="font:20px Georgia,serif">' +
                '<p id="story" style="font-size:20px!important">The predominant family owns this long paragraph.' +
                '<span id="aside-font" style="font-family:Arial">Aside</span></p>' +
                '<p id="detail" style="font-size:12px">Details</p>' +
                '<h2 id="heading" style="font:20px Verdana">Excluded heading</h2>' +
                '<span hidden style="font-family:Verdana">Hidden text</span></article>';
        `);
        await openPopup(driver);
        await driver.wait(() => popup("return !!document.querySelector('#line-source button') && !document.querySelector('#line-apply').disabled"), 15000);
        assert.equal(await popup("return document.querySelector('#line-source-name').textContent"), 'Georgia');
        assert.deepEqual(await popup("return Array.from(document.querySelectorAll('#line-source button'), b => b.textContent)"), ['Arial', 'Georgia']);

        await popup("return AFFOLineChangePopup.selectFont({})");
        await popup("document.querySelector('#line-apply').click()");
        await driver.wait(() => popup("return document.querySelector('#line-status').textContent.includes('Choose a font or parameter')"), 5000);
        await popup("return AFFOLineChangePopup.selectFont({fontSizeScale:150})");
        await popup("document.querySelector('#line-apply').click()");
        await driver.wait(async () => (await sizes())[0] === '30px', 10000);
        assert.deepEqual(await sizes(), ['30px', '20px', '20px', '18px']);
        assert.equal(await driver.executeScript("return getComputedStyle(document.querySelector('#story')).fontFamily"), 'Georgia, serif');
        await driver.wait(() => popup("return document.querySelector('#line-rules li')?.textContent.includes('Default (parameters only)')"), 10000);

        await driver.executeScript(`
            const extra = document.createElement('p');
            extra.id = 'added';
            extra.textContent = 'New paragraph';
            document.querySelector('article').append(extra);
            document.querySelector('#detail').style.fontSize = '16px';
        `);
        await driver.wait(() => driver.executeScript("return getComputedStyle(document.querySelector('#added')).fontSize === '30px'"), 10000);
        assert.deepEqual(await sizes(), ['30px', '20px', '20px', '24px']);
        await popup("document.querySelector('#line-rules .delete-favorite-btn').click()");
        await driver.wait(async () => (await sizes())[0] === '20px', 10000);
        assert.deepEqual(await sizes(), ['20px', '20px', '20px', '16px']);
        assert.equal(await driver.executeScript("return document.querySelector('#story').style.getPropertyPriority('font-size')"), 'important');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Substack defaults sample both pools while a saved directory uses its own substitutions', async t => {
    const server = http.createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><meta name="generator" content="Substack"><article>
            <p style="font-family:Spectral">Story</p>
            <p style="font-family:'Roboto Slab'">Second paragraph</p>
            <p style="font-family:'SF Pro Display'">Third paragraph</p>
        </article>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const { driver, profileDir } = await setup();
    const base = 'http://127.0.0.1:' + server.address().port;
    const map = { '127.0.0.1/saved/': { lineChange: [
        { source: 'Spectral', target: { fontName: 'Verdana', fontSource: 'local' } },
    ] } };
    const waitForFamilies = async expected => {
        let families;
        await driver.wait(async () => {
            families = await driver.executeScript(`
                return Array.from(document.querySelectorAll('article p'), p => getComputedStyle(p).fontFamily.replace(/^['"]|['"]$/g, ''));
            `);
            return families.length === expected.length && families.every((name, index) => name === expected[index]);
        }, 10000, () => 'Expected ' + expected.join(', ') + ', observed ' + families.join(', '));
    };
    try {
        await openPopup(driver);
        await popupExec(driver, `return browser.storage.local.set({
            affoApplyMap: ${JSON.stringify(map)},
            affoFavorites: {
                Book: {fontName:'Georgia', fontSource:'local'},
                News: {fontName:'Arial', fontSource:'local'}
            },
            affoSubstackRouletteSerif: ['Book'],
            affoSubstackRouletteSans: ['News']
        })`);
        await closePopup(driver);
        await driver.get(base + '/story');
        await waitForFamilies(['Georgia', 'Georgia', 'Arial']);
        await driver.get(base + '/saved/story');
        await waitForFamilies(['Verdana', 'Roboto Slab', 'SF Pro Display']);
        await openPopup(driver);
        assert.deepEqual(await popupExec(driver, "return browser.storage.local.get('affoApplyMap').then(data => data.affoApplyMap)"), map);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change isolates text and navigation edits while following stylesheet and inheritance changes', async () => {
    const { driver, profileDir } = await setup();
    const page = script => driver.executeScript(script);
    try {
        await page(`
            document.body.innerHTML = '<nav>Menu</nav><article style="font:20px Georgia,serif">' +
                '<style>.fixed.bottom-0 { position:fixed; bottom:0 } .h-0 { height:0; overflow:hidden }</style>' +
                '<div class="fixed bottom-0 h-0">Reactions</div>' +
                '<div role="progressbar"><div id="indicator"></div></div>' +
                '<p id="stable">Stable paragraph</p>' +
                '<div class="frb" style="font-family:Arial"><p id="notice">Banner</p></div>' +
                '<div id="feed"> </div>' +
                '<div id="owner">Parent <span id="nested" style="font-size:12px">Child</span></div>' +
                '</article>';
        `);
        await openPopup(driver);
        await popupExec(driver, `return getActiveOrigin().then(scope => browser.storage.local.set({
            affoApplyMap: { [scope]: { lineChange: [{ source: 'Georgia', target: { fontSizeScale: 150 } }] } }
        })).then(() => true);`);
        await closePopup(driver);
        await driver.wait(() => page("return document.querySelector('#stable').style.fontSize === '30px'"), 10000);
        await page(`
            window.stableWrites = 0;
            new MutationObserver(records => { window.stableWrites += records.length; })
                .observe(document.querySelector('#stable'), { attributes: true, attributeFilter: ['style'] });
            document.querySelector('.frb').style.fontFamily = 'Georgia';
            document.querySelector('.frb').classList.add('frb-mini');
            document.querySelector('nav').classList.toggle('open');
            document.querySelector('#feed').firstChild.data = 'Update';
        `);
        await driver.wait(() => page("return document.querySelector('#feed').style.fontSize === '30px'"), 10000);
        await page(`
            document.querySelector('#feed').textContent = ' ';
            document.querySelector('#nested').firstChild.data = 'Updated child';
        `);
        await driver.wait(() => page("return !document.querySelector('#feed').style.fontSize"), 10000);
        assert.equal(await page("return document.querySelector('#nested').style.fontSize"), '18px');
        assert.equal(await page("return document.querySelector('#notice').style.fontSize"), '30px');
        assert.equal(await page('return window.stableWrites'), 0, 'Unrelated paragraphs should not be repainted');

        await page(`
            const theme = document.createElement('div');
            theme.className = '__NoScript_Theme__';
            const canvas = document.createElement('canvas');
            for (const overlay of [theme, canvas]) {
                overlay.style.cssText = 'position:fixed;pointer-events:none';
                document.documentElement.append(overlay);
            }
            canvas.style.opacity = '0';
            document.querySelector('#feed').textContent = 'Swipe';
        `);
        await driver.wait(() => page("return document.querySelector('#feed').style.fontSize === '30px'"), 10000);
        await page(`
            document.querySelector('html > canvas').remove();
            document.querySelector('html > .__NoScript_Theme__').remove();
            document.querySelector('#feed').textContent = ' ';
        `);
        await driver.wait(() => page("return !document.querySelector('#feed').style.fontSize"), 10000);
        assert.equal(await page('return window.stableWrites'), 0, 'Gesture overlays should not repaint the article');

        for (const text of ['Scrolling', ' ']) {
            await page(`
                document.querySelector('.fixed').classList.toggle('h-0');
                document.querySelector('#indicator').style.width = '${text.trim() ? 40 : 50}%';
                document.querySelector('#feed').textContent = '${text}';
            `);
            const size = text.trim() ? '30px' : '';
            await driver.wait(() => page(`return document.querySelector('#feed').style.fontSize === '${size}'`), 10000);
            assert.equal(await page('return window.stableWrites'), 0, 'Scroll controls should not repaint the article');
        }

        await page(`
            const style = document.createElement('style');
            style.textContent = '#stable { font-family: Arial !important }';
            document.querySelector('nav').append(style);
        `);
        await driver.wait(() => page("return !document.querySelector('#stable').style.fontSize"), 10000);
        await page("document.querySelector('nav style').remove()");
        await driver.wait(() => page("return document.querySelector('#stable').style.fontSize === '30px'"), 10000);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change keeps the viewport stable during scroll effects and full rescans', async () => {
    const { driver, profileDir } = await setup();
    const page = script => driver.executeScript(script);
    try {
        await page(`
            document.body.innerHTML = '<style>body { font:12px/1 Georgia } p { margin:0 }' +
                '#placeholder, img { display:block; height:12px }' +
                '.alternate { font-family:Arial } .refresh #probe { font-family:Georgia }</style>' +
                '<header>Progress</header><div id="placeholder"></div><section><p id="lead">Lead</p></section>' +
                '<article>' + '<p>Article text</p>'.repeat(300) + '</article>' +
                '<p id="probe" class="alternate">Probe</p>';
        `);
        await openPopup(driver);
        await popupExec(driver, `return getActiveOrigin().then(scope => browser.storage.local.set({
            affoApplyMap: { [scope]: { lineChange: [{ source: 'Georgia', target: { fontSize: 24 } }] } }
        })).then(() => true);`);
        await closePopup(driver);
        const waitForSize = (selector, size) => driver.wait(() => page(
            `return getComputedStyle(document.querySelector('${selector}')).fontSize === '${size}px'`
        ), 10000);
        await waitForSize('article p:last-child', 24);
        const top = await page(`
            window.retags = 0;
            new MutationObserver(records => { window.retags += records.length; })
                .observe(document.querySelector('article p'), { attributes: true });
            scrollTo(0, document.documentElement.scrollHeight - innerHeight - 100);
            return scrollY;
        `);
        assert.ok(top > 3600, 'Position must exceed the original article height');
        await page(`
            document.querySelector('header').style.width = '90%';
            document.querySelector('#placeholder').replaceWith(document.createElement('img'));
            document.querySelector('section').classList.add('alternate');
        `);
        await waitForSize('#lead', 12);
        assert.equal(await page('return window.retags'), 0);
        await page("document.querySelector('section').classList.remove('alternate')");
        await waitForSize('#lead', 24);
        assert.equal(await page('return scrollY'), top);
        await page("document.body.classList.add('refresh')");
        await waitForSize('#probe', 24);
        assert.ok(await page('return window.retags') > 0, 'Body change must trigger a full rescan');
        assert.equal(await page('return scrollY'), top);
        assert.equal(await page('return getComputedStyle(document.documentElement).overflowAnchor'), 'auto');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change updates collapsed sections and lists original sources without repainting the lead', async () => {
    const { driver, profileDir } = await setup();
    const page = script => driver.executeScript(script);
    const call = action => popupExec(driver, `return sendMessageToTargetTab({
        type: 'affoLineChange', action: '${action}', family: 'Arial'
    })`);
    const changed = (id, expected) => driver.wait(() => page(
        `const el = document.getElementById('${id}');
         return '${expected}' ? getComputedStyle(el).fontFamily === '${expected}' :
             !el.hasAttribute('data-affo-lc') && !el.style.fontFamily;`
    ), 10000);
    try {
        await page(`
            document.body.innerHTML = '<article style="font-family:Arial">' +
                '<p id="lead">Visible lead</p>' +
                '<section id="part" hidden="until-found"><p id="story">Story</p>' +
                '<p style="font-family:Verdana">The longest paragraph determines the preferred family.</p>' +
                '<section id="child" hidden="until-found"><p id="inner">Inner</p></section></section>' +
                '<p hidden style="display:block; font-family:Tahoma">Shown</p></article>';
        `);
        await openPopup(driver);
        await popupExec(driver, `return getActiveOrigin().then(scope => browser.storage.local.set({
            affoApplyMap: { [scope]: { lineChange: [{ source: 'Arial', target: { fontName: 'Georgia', fontSource: 'local' } }] } }
        })).then(() => true);`);
        await changed('lead', 'Georgia');
        await closePopup(driver);
        await page(`
            window.leadWrites = 0;
            new MutationObserver(records => { window.leadWrites += records.length; })
                .observe(document.querySelector('#lead'), { attributes: true, attributeFilter: ['style', 'data-affo-lc'] });
        `);
        await openPopup(driver);
        assert.deepEqual((await call('list')).families, ['Arial', 'Tahoma']);
        assert.equal(await page("return document.querySelector('#story').hasAttribute('data-affo-lc')"), false);
        await page("document.querySelector('#part').removeAttribute('hidden')");
        await changed('story', 'Georgia');
        const expanded = await call('list');
        assert.deepEqual(expanded.families, ['Arial', 'Tahoma', 'Verdana']);
        assert.equal(expanded.preferredFamily, 'Verdana');
        assert.equal(await page("return document.querySelector('#inner').hasAttribute('data-affo-lc')"), false);
        await page("document.querySelector('#part').setAttribute('hidden', 'until-found')");
        await changed('story', '');
        assert.equal((await call('list')).preferredFamily, 'Arial');
        assert.equal(await page('return window.leadWrites'), 0);
        await call('toggle');
        const marked = () => page("return Array.from(CSS.highlights.get('affo-line-change'), range => range.startContainer.parentElement.id)");
        assert.deepEqual(await marked(), ['lead']);
        await page("document.querySelector('#part').removeAttribute('hidden')");
        await driver.wait(async () => (await marked()).includes('story'), 10000);
        assert.deepEqual(await marked(), ['lead', 'story']);
        await call('clear');
        await page("document.querySelector('#child').removeAttribute('hidden')");
        await changed('inner', 'Georgia');
        await page("document.querySelector('#part').setAttribute('hidden', 'until-found')");
        await changed('inner', '');
        await page("document.querySelector('#inner').textContent = 'Changed inside a closed section'");
        assert.deepEqual((await call('list')).families, ['Arial', 'Tahoma']);

        await page(`
            document.querySelector('article').insertAdjacentHTML('beforeend',
                '<details id="disclosure"><summary id="summary">Hi</summary>' +
                '<p id="more">More</p></details>');
        `);
        await changed('summary', 'Georgia');
        assert.equal(await page("return document.querySelector('#more').hasAttribute('data-affo-lc')"), false);
        await page("document.querySelector('#disclosure').open = true");
        await changed('more', 'Georgia');
        await page("document.querySelector('#disclosure').open = false");
        await changed('more', '');
        await changed('summary', 'Georgia');

        await page("document.querySelector('#lead').textContent = 'A'");
        assert.equal((await call('list')).preferredFamily, 'Tahoma');
        await page(`
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'data:text/css,' + encodeURIComponent('#lead { font-family: Verdana !important }');
            document.head.append(link);
        `);
        await changed('lead', '');
        assert.ok((await call('list')).families.includes('Verdana'));
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change reuses unchanged until-found sections and invalidates hidden edits', async () => {
    const { driver, profileDir } = await setup();
    const page = script => driver.executeScript(script);
    const popup = script => popupExec(driver, script);
    const list = () => popup("return sendMessageToTargetTab({type:'affoLineChange', action:'list'})");
    const toggle = hidden => page(hidden
        ? "document.querySelector('#part').setAttribute('hidden','until-found')"
        : "document.querySelector('#part').removeAttribute('hidden')");
    const storyFont = () => page("return getComputedStyle(document.querySelector('#story')).fontFamily");
    try {
        await page(`
            document.body.innerHTML = '<article style="font-family:Arial"><p>Lead</p>' +
              '<section id="part" hidden="until-found"><section><p id="story">Story</p>' +
              '<p id="second" style="font-family:Georgia">This is the longest text by far.</p></section></section></article>';
        `);
        await openPopup(driver);
        await popup(`return getActiveOrigin().then(scope => browser.storage.local.set({
            affoApplyMap: { [scope]: { lineChange: [
                { source: 'Arial', target: { fontName: 'Georgia', fontSource: 'local' } },
                { source: 'Georgia', target: { fontName: 'Verdana', fontSource: 'local' } }
            ] } }
        })).then(() => true)`);
        assert.deepEqual((await list()).families, ['Arial']);
        await toggle(false);
        await driver.wait(async () => await storyFont() === 'Georgia', 10000);
        assert.equal(await page("return getComputedStyle(document.querySelector('#second')).fontFamily"), 'Verdana');
        await page(`
            window.sectionWrites = 0;
            new MutationObserver(records => { window.sectionWrites += records.length; })
                .observe(document.querySelector('#part'), { subtree: true, attributeFilter: ['style', 'data-affo-lc'] });
        `);
        await toggle(true);
        assert.deepEqual((await list()).families, ['Arial']);
        await toggle(false);
        const reopened = await list();
        assert.deepEqual(reopened.families, ['Arial', 'Georgia']);
        assert.equal(reopened.preferredFamily, 'Georgia');
        assert.equal(await storyFont(), 'Georgia');
        assert.equal(await page('return window.sectionWrites'), 0);

        await toggle(true);
        await page("document.querySelector('#story').textContent = 'A longer story that changes the original source ranking while hidden.'");
        assert.deepEqual((await list()).families, ['Arial']);
        await toggle(false);
        assert.equal((await list()).preferredFamily, 'Arial');
        assert.equal(await storyFont(), 'Georgia');
        await toggle(true);
        await popup("return browser.storage.local.set({affoApplyMap:{}}).then(() => true)");
        await driver.wait(async () => await storyFont() === 'Arial', 10000);
        assert.equal(await page("return getComputedStyle(document.querySelector('#second')).fontFamily"), 'Georgia');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change edits shared rules without retagging owners or following replacement chains', async () => {
    const { driver, profileDir } = await setup();
    const page = script => driver.executeScript(script);
    const rule = (source, fontName) => ({ source, target: { fontName, fontSource: 'local', letterSpacing: 0 } });
    const apply = rules => popupExec(driver, `return getActiveOrigin().then(scope =>
        browser.storage.local.set({affoApplyMap: { [scope]: {lineChange: ${JSON.stringify(rules)}} }})).then(() => true)`);
    const families = () => page("return Array.from(document.querySelectorAll('article p, article span'), el => getComputedStyle(el).fontFamily)");
    try {
        await page(`document.body.innerHTML = '<article style="font-family:Arial">' +
            '<p>First <span style="font-family:Verdana">Protected</span></p>' +
            '<p>Second <span style="font-family:Verdana">Protected again</span></p>' +
            '<p style="font-family:Georgia,Arial">Third</p>' +
            '<p style="font-family:Tahoma,Arial">Fallback only</p></article>'`);
        await openPopup(driver);
        const georgia = rule('Georgia', 'Courier');
        await apply([rule('Arial', 'Georgia'), georgia]);
        await driver.wait(async () => (await families())[0] === 'Georgia', 10000);
        assert.deepEqual(await families(), ['Georgia', 'Verdana', 'Georgia', 'Verdana', 'Courier', 'Tahoma, Arial']);
        const tokens = await page(`
            window.writes = 0;
            new MutationObserver(records => {window.writes += records.length;})
                .observe(document.querySelector('article'), {subtree:true, attributes:true, attributeFilter:['style','data-affo-lc']});
            return Array.from(document.querySelectorAll('article p, article span'), el => el.getAttribute('data-affo-lc'));`);
        assert.ok(tokens[0] && tokens[1] && tokens[4]);
        assert.equal(tokens[0], tokens[2]);
        assert.equal(tokens[1], tokens[3]);
        assert.notEqual(tokens[0], tokens[1]);
        assert.equal(tokens[5], null);
        // Editing a substitution in the popup moves it to the end of the array.
        await apply([georgia, rule('Arial', 'Tahoma')]);
        await driver.wait(async () => (await families())[0] === 'Tahoma', 10000);
        assert.deepEqual(await families(), ['Tahoma', 'Verdana', 'Tahoma', 'Verdana', 'Courier', 'Tahoma, Arial']);
        assert.equal(await page('return window.writes'), 0);
        await apply([]);
        await driver.wait(async () => (await families())[0] === 'Arial', 10000);
        assert.equal(await page("return document.querySelectorAll('[data-affo-lc],[data-affo-lc-active]').length"), 0);
        assert.deepEqual(await families(), ['Arial', 'Verdana', 'Arial', 'Verdana', 'Georgia, Arial', 'Tahoma, Arial']);
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change refreshes an idle source list after text and visibility changes', async () => {
    const { driver, profileDir } = await setup();
    const list = () => popupExec(driver, "return sendMessageToTargetTab({type:'affoLineChange',action:'list'})");
    try {
        await driver.executeScript(`
            document.body.innerHTML = '<article style="font-family:Arial">' +
                '<p>Paragraph</p>'.repeat(1000) +
                '<p id="extra" hidden style="font-family:Verdana">Extra</p></article>';
        `);
        await openPopup(driver);
        assert.deepEqual((await list()).families, ['Arial']);
        assert.equal((await list()).preferredFamily, 'Arial');
        await driver.executeScript("document.getElementById('extra').hidden = false");
        assert.deepEqual((await list()).families, ['Arial', 'Verdana']);
        await driver.executeScript("document.getElementById('extra').firstChild.data = 'x'.repeat(12000)");
        assert.equal((await list()).preferredFamily, 'Verdana');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('LC scale edits use each original size and preserve independent rules, guards and page edits', async () => {
    const { driver, profileDir } = await setup();
    const page = script => driver.executeScript(script);
    const apply = rules => popupExec(driver, `return getActiveOrigin().then(scope =>
        browser.storage.local.set({affoApplyMap: { [scope]: {lineChange: ${JSON.stringify(rules)}} }})).then(() => true)`);
    const rule = (source, scale) => ({ source, target: { fontSizeScale: scale, letterSpacing: 0 } });
    const sizes = () => page(`return Array.from(document.querySelectorAll('article [id]'),
        el => parseFloat(getComputedStyle(el).fontSize))`);
    try {
        await page(`document.body.innerHTML = '<nav style="font-size:13.125px">Reference</nav><article style="font:16px Arial">' +
            '<p id="lead">Lead <a id="link" style="font-size:75%"><u id="word">nested</u></a> tail ' +
            '<span id="other" style="font-family:Georgia">Independent</span>' +
            '<span id="guard" style="font-family:Verdana">Protected</span></p>' +
            '<p id="small" style="font-size:10.5px!important">Small</p>' +
            '<p id="zero" style="font-size:0">Zero</p></article>'`);
        await openPopup(driver);
        const other = rule('Georgia', 150);
        await apply([rule('Arial', 125), other]);
        await driver.wait(async () => (await sizes())[0] === 20, 10000);
        // Gecko rounds computed pixels to layout units. Check the exact
        // declaration as well as the rendering of an equal native size.
        assert.equal(await page("return document.querySelector('#small').style.fontSize"), '13.125px');
        const fractional = await page("return parseFloat(getComputedStyle(document.querySelector('nav')).fontSize)");
        assert.deepEqual(await sizes(), [20, 15, 15, 24, 16, fractional, 0]);
        await page(`window.edited = [];
            new MutationObserver(records => window.edited.push(...records.map(r => r.target.id)))
                .observe(document.querySelector('article'), {subtree:true, attributes:true, attributeFilter:['style']})`);
        await apply([other, rule('Arial', 150)]);
        await driver.wait(async () => (await sizes())[0] === 24, 10000);
        assert.deepEqual(await sizes(), [24, 18, 18, 24, 16, 15.75, 0]);
        assert.deepEqual(await page('return window.edited.sort()'), ['lead', 'link', 'small', 'word']);
        await apply([other, rule('Arial', 100)]);
        await driver.wait(async () => (await sizes())[0] === 16, 10000);
        assert.deepEqual(await sizes(), [16, 12, 12, 24, 16, 10.5, 0]);
        await page(`document.querySelector('#small').style.setProperty('font-size', '14px', 'important');
            document.querySelector('article').insertAdjacentHTML('beforeend', '<p id="more" style="font-size:18px">Added</p>')`);
        await driver.wait(() => page("return document.querySelector('#more').style.getPropertyPriority('font-size') === 'important'"), 10000);
        await apply([other, rule('Arial', 125)]);
        await driver.wait(async () => (await sizes())[0] === 20, 10000);
        assert.deepEqual(await sizes(), [20, 15, 15, 24, 16, 17.5, 0, 22.5]);
        await apply([]);
        await driver.wait(() => page("return !document.querySelector('#lead').style.fontSize"), 10000);
        assert.deepEqual(await sizes(), [16, 12, 12, 16, 16, 14, 0, 18]);
        assert.equal(await page("return document.querySelector('#small').style.getPropertyPriority('font-size')"), 'important');
        assert.equal(await page("return document.querySelector('#link').style.fontSize"), '75%');
    } finally {
        await teardown(driver, profileDir);
    }
});

test('Line Change skips flag and emoji overrides and preserves them in inline replacements', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    const family = () => driver.executeScript("return getComputedStyle(document.querySelector('#sample')).fontFamily");
    try {
        await driver.executeScript(`
            document.fonts.add(new FontFace('XEmojiOverridesFirefox', 'local(Arial)', {unicodeRange:'U+1F52B, U+1F1E6-1F1FF'}));
            document.body.innerHTML = '<p id="sample" style="font-family:XEmojiOverridesFirefox,TwitterChirp,serif!important">NASA</p>';
        `);
        await openPopup(driver);
        await driver.wait(() => popup("return !!document.querySelector('#line-source button') && !document.querySelector('#line-apply').disabled"), 15000);
        assert.deepEqual(await popup("return Array.from(document.querySelectorAll('#line-source button'), b => b.textContent)"), ['TwitterChirp']);
        await popup("return AFFOLineChangePopup.selectFont({fontName:'Arial',fontSource:'local'})");
        await popup("document.querySelector('#line-apply').click()");
        await driver.wait(async () => (await family()).replace(/\s/g, '') === 'XEmojiOverridesFirefox,Arial,serif', 10000);
        await popup("return browser.storage.local.set({affoDetectionSkipFonts:['twitterchirp']})");
        await driver.wait(async () => (await family()).includes('TwitterChirp'), 10000);
    } finally {
        await teardown(driver, profileDir);
    }
});
