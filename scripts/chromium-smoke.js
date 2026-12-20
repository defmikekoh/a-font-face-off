#!/usr/bin/env node
'use strict';

// Shared assertions for disposable desktop and Android Chromium sessions.
/* global WebSocket, fetch, clearTimeout */
const { readLineChangeLayout, assertLineChangeLayout } = require('../tests/line-change-layout');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

async function connect(endpoint) {
    const socket = new WebSocket(endpoint);
    const pending = new Map();
    const events = [];
    let nextId = 0;
    socket.addEventListener('message', event => {
        const message = JSON.parse(event.data);
        if (!message.id) { events.push(message); return; }
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error(JSON.stringify(message.error)));
        else request.resolve(message.result);
    });
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    return {
        events,
        close() { socket.close(); },
        send(method, params = {}) {
            return new Promise((resolve, reject) => {
                const id = ++nextId;
                const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 50000);
                pending.set(id, { resolve, reject, timer });
                socket.send(JSON.stringify({ id, method, params }));
            });
        },
        async evaluate(expression) {
            const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
            return result.result.value;
        }
    };
}

async function until(check, description, timeout = 20000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const result = await check();
        if (result) return result;
        await delay(200);
    }
    throw new Error(`Timed out waiting for ${description}`);
}

async function runChromiumSmoke({endpoint, extensionId, output, desktop = false, metadata = {}}) {
    if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('Supply --extension-id from the installed AFFO extension');
    if (!['127.0.0.1', 'localhost'].includes(new URL(endpoint).hostname)) throw new Error('Use a loopback debugging endpoint');
    const targets = async () => (await fetch(endpoint + '/json')).json();
    const clients = [];
    const report = { startedAt: new Date().toISOString(), extensionId, ...metadata, checks: [] };
    const record = (name, details) => { report.checks.push({ name, ...details }); console.log(`PASS ${name}`); };
    async function attach(target) { const client = await connect(target.webSocketDebuggerUrl); clients.push(client); return client; }
    try {
        const list = await targets();
        const pageTarget = list.find(target => target.url === 'https://example.com/');
        const popupTarget = list.find(target => target.url.startsWith(`chrome-extension://${extensionId}/popup.html`));
        const managerTarget = list.find(target => /^(vivaldi|chrome):\/\/extensions/.test(target.url));
        assert.ok(pageTarget && popupTarget && managerTarget, 'Open example.com, AFFO popup.html, and the extensions manager before running');
        const page = await attach(pageTarget);
        const popup = await attach(popupTarget);
        const manager = await attach(managerTarget);
        const errorBaseline = await manager.evaluate(`new Promise(resolve=>chrome.developerPrivate.getExtensionInfo('${extensionId}',info=>resolve(info.runtimeErrors.map(error=>({id:error.id,occurrences:error.occurrences})))))`);
        await until(() => popup.evaluate('document.readyState === \"complete\" && typeof browser !== \"undefined\" && typeof applyFontToPage === \"function\"'), 'popup initialization');
        report.userAgent = await page.evaluate('navigator.userAgent');
        const manifest = await popup.evaluate('browser.runtime.getManifest()');
        assert.equal(manifest.manifest_version, 3);
        assert.ok(manifest.background.service_worker);
        const tabId = await popup.evaluate(`browser.tabs.query({}).then(tabs => tabs.find(tab => tab.url === 'https://example.com/').id)`);
        await popup.evaluate(`window.sourceTabId=${tabId}; window.currentTabHostname='example.com'; browser.storage.local.set({affoApplyMap:{},affoBlockJavaScriptDomains:['blocked.example']})`);
        await page.send('Page.reload', {ignoreCache:true});
        await until(() => popup.evaluate(`browser.tabs.sendMessage(${tabId}, {type:'affoGetPageInfo'}, {frameId:0})
            .then(info => info?.ok && info.href === 'https://example.com/', () => false)`), 'content script');
        record('MV3 installation and content script', { tabId });

        await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<p id="affo-test-a" style="font-family:Arial,sans-serif">First</p><p id="affo-test-g" style="font-family:Georgia,Arial,serif">Second</p>')`);
        if (desktop) {
            await page.evaluate(`document.fonts.add(new FontFace('EmojiOnly', 'local(Arial)', {unicodeRange:'U+1F52B,U+1F1EE,U+1F1F7'}));
                document.body.insertAdjacentHTML('beforeend', '<p id="affo-emoji" style="font-family:EmojiOnly,ManualOverride,Arial,serif">Text</p>')`);
            await popup.evaluate("browser.storage.local.set({affoDetectionSkipFonts:['manualoverride']})");
        }
        await popup.evaluate("switchMode('line-change', true)");
        const sourceOption = family => `Array.from(document.querySelectorAll('#line-source button[role="option"]:not(:disabled)')).find(button => button.textContent === ${JSON.stringify(family)})`;
        const sourceReady = family => until(() => popup.evaluate(`!!(${sourceOption(family)})`), `Line Change source ${family}`);
        async function selectLineSource(family) {
            await sourceReady(family);
            await popup.evaluate("document.querySelector('#line-out-grip').click()");
            await popup.evaluate(`(${sourceOption(family)}).click()`);
            await until(() => popup.evaluate(`(${sourceOption(family)})?.getAttribute('aria-selected') === 'true'`), `selected Line Change source ${family}`);
            await popup.evaluate("document.querySelector('#line-out-grip').click()");
        }
        const arialTrash = '#line-rules button[aria-label="Remove substitution for Arial"]';
        const ruleCount = count => until(() => popup.evaluate(`document.querySelectorAll('#line-rules li').length === ${count} && !!document.querySelector('#line-source button:not(:disabled)')`), `${count} Line Change substitutions`);
        await sourceReady('Arial');
        assertLineChangeLayout(assert, await popup.evaluate(`(${readLineChangeLayout})()`));
        record('Compact Line Change Preview and Substitutions layout');
        await selectLineSource('Arial');
        if (desktop) {
            await popup.evaluate("document.querySelector('#line-highlight').click()");
            const marked = () => page.evaluate("Array.from(CSS.highlights.get('affo-line-change') || [], r => r.startContainer.parentElement.id)");
            await until(async () => (await marked()).includes('affo-test-a'), 'original Arial highlighted');
            assert.ok(!(await marked()).includes('affo-test-g'));
            assert.ok((await marked()).includes('affo-emoji'));
            await sourceReady('Arial');
            await popup.evaluate("AFFOLineChangePopup.selectFont({fontName:'Georgia', fontSource:'local', fontSize:27,letterSpacing:0}).then(()=>document.querySelector('#line-apply').click())");
            await until(() => page.evaluate("getComputedStyle(document.querySelector('#affo-test-a')).fontFamily === 'Georgia'"), 'Arial substitution');
            assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#affo-test-a')).fontSize"), '27px');
            const emojiStack = () => page.evaluate("getComputedStyle(document.querySelector('#affo-emoji')).fontFamily");
            assert.equal(await emojiStack(), 'EmojiOnly, ManualOverride, Georgia, serif');
            await popup.evaluate("browser.storage.local.set({affoDetectionSkipFonts:[]})");
            await page.send('Page.bringToFront');
            await until(async () => await emojiStack() === 'EmojiOnly, ManualOverride, Arial, serif', 'skip list reset');
            await page.evaluate("document.querySelector('#affo-emoji').remove()");
            await ruleCount(1);
            // The observer schedules its work with requestAnimationFrame.
            await page.send('Page.bringToFront');
            await page.evaluate(`document.body.insertAdjacentHTML('beforeend',
                '<section id="affo-collapse" hidden="until-found"><p id="affo-late" style="font-family:Arial">Late</p></section>')`);
            const listFamilies = () => popup.evaluate("sendMessageToTargetTab({type:'affoLineChange',action:'list'}).then(info=>info.families)");
            assert.ok((await listFamilies()).includes('Arial'));
            assert.ok(!(await marked()).includes('affo-late'));
            await page.evaluate("document.querySelector('#affo-collapse').removeAttribute('hidden')");
            await until(async () => (await marked()).includes('affo-late'), 'expanded text highlighted');
            assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#affo-late')).fontFamily"), 'Georgia');
            await page.evaluate("document.querySelector('#affo-collapse').setAttribute('hidden','until-found')");
            await until(async () => !(await marked()).includes('affo-late'), 'collapsed text unmarked');
            assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#affo-late')).fontFamily"), 'Arial');
            await popup.send('Page.bringToFront');
            record('Line Change hidden section reveal and collapse');
            await selectLineSource('Georgia');
            await until(async () => (await marked()).includes('affo-test-g'), 'original Georgia highlighted after substitution');
            assert.ok(!(await marked()).includes('affo-test-a'));
            const originalSize = await page.evaluate("parseFloat(getComputedStyle(document.querySelector('#affo-test-g')).fontSize)");
            await popup.evaluate("AFFOLineChangePopup.selectFont({fontName:'Lora',fontSizeScale:125,fontWeight:600,fontStyle:'italic',fontColor:'#FF0000',lineHeight:1.8,letterSpacing:0.04,variableAxes:{wght:530}}).then(()=>document.querySelector('#line-apply').click())");
            await ruleCount(2);
            const styles = await page.evaluate(`(() => {
                const css = getComputedStyle(document.querySelector('#affo-test-g'));
                return Object.fromEntries(['fontFamily','fontSize','fontWeight','fontStyle','color','lineHeight','letterSpacing','fontVariationSettings'].map(property => [property, css[property]]));
            })()`);
            const {fontSize, lineHeight, letterSpacing, ...fontStyles} = styles;
            assert.deepEqual(fontStyles, {fontFamily: 'Lora', fontWeight: '600', fontStyle: 'italic', color: 'rgb(255, 0, 0)', fontVariationSettings: '"wght" 530'});
            const scaledSize = originalSize * 1.25;
            for (const [actual, expected] of [[fontSize, scaledSize], [lineHeight, scaledSize * 1.8], [letterSpacing, scaledSize * .04]]) {
                assert.ok(actual.endsWith('px') && Math.abs(parseFloat(actual) - expected) < .001, `Expected ${expected}px, got ${actual}`);
            }
            await popup.evaluate(`document.querySelector(${JSON.stringify(arialTrash)}).click()`);
            await until(() => page.evaluate("getComputedStyle(document.querySelector('#affo-test-a')).fontFamily.startsWith('Arial')"), 'independent removal');
            assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#affo-test-g')).fontFamily"), 'Lora');
            await ruleCount(1);
            await popup.evaluate("document.querySelector('[data-mode=third-man-in]').click()");
            await until(() => popup.evaluate("document.querySelector('#custom-confirm').classList.contains('visible')"), 'mode conflict confirmation');
            await popup.evaluate("document.querySelector('#custom-confirm-cancel').click()");
            assert.equal(await popup.evaluate('currentViewMode'), 'line-change');
            assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#affo-test-g')).fontFamily"), 'Lora');
            await popup.evaluate("document.querySelector('[data-mode=third-man-in]').click()");
            await until(() => popup.evaluate("document.querySelector('#custom-confirm').classList.contains('visible')"), 'repeat confirmation');
            await popup.evaluate("document.querySelector('#custom-confirm-ok').click()");
            await until(() => page.evaluate("getComputedStyle(document.querySelector('#affo-test-g')).fontFamily.startsWith('Georgia')"), 'restore after confirmed switch');
            await until(() => popup.evaluate("currentViewMode === 'third-man-in' && !document.body.classList.contains('mode-switching')"), 'confirmed mode switch');
            record('Line Change original families, highlight, full font configs, and independent removal');
            for (const mode of ['faceoff', 'third-man-in', 'body-contact']) {
                if (mode === 'body-contact') await popup.evaluate("document.querySelector('#shared-mode-tab').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true}))");
                else await popup.evaluate(`document.querySelector('[data-mode="${mode}"]').click()`);
                await until(() => popup.evaluate(`!document.body.classList.contains('mode-switching') && currentViewMode === '${mode}' && document.body.classList.contains('view-${mode}') && document.querySelector('[data-mode="${mode}"]').classList.contains('active')`), `${mode} UI`);
            }
            await popup.evaluate("switchMode('line-change')");
            assert.ok(await popup.evaluate(`(() => {
                const button = document.querySelector('#line-apply');
                const bounds = button.getBoundingClientRect();
                return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === button;
            })()`), 'Body Contact panel overlay releases Line Change touch targets');
            await popup.evaluate("switchMode('body-contact')");
            record('Desktop popup mode switching', {surface: 'extension tab', modes: ['faceoff', 'third-man-in', 'body-contact']});
        } else {
            await popup.evaluate("AFFOLineChangePopup.selectFont({fontName:'Georgia',fontSource:'local'}).then(()=>document.querySelector('#line-apply').click())");
            await until(() => page.evaluate("getComputedStyle(document.querySelector('#affo-test-a')).fontFamily === 'Georgia'"), 'Android Arial substitution');
            await ruleCount(1);
            assert.equal(await popup.evaluate(`document.querySelector(${JSON.stringify(arialTrash)})?.textContent`), '🗑️');
            await popup.evaluate(`document.querySelector(${JSON.stringify(arialTrash)}).click()`);
            await until(() => page.evaluate("getComputedStyle(document.querySelector('#affo-test-a')).fontFamily.startsWith('Arial')"), 'Android substitution removed');
            await popup.evaluate("switchMode('body-contact')");
            record('Android Line Change Apply and removal');
        }
        const originalFont = await page.evaluate("getComputedStyle(document.querySelector('p')).fontFamily");
        const applied = await popup.evaluate(`applyFontToPage('body',{fontName:'Lora',variableAxes:{}})`);
        assert.equal(applied, true);
        const body = await until(async () => {
            const value = await page.evaluate(`({font:getComputedStyle(document.querySelector('p')).fontFamily,loaded:document.fonts.check('16px Lora')})`);
            return value.font.includes('Lora') && value.loaded && value;
        }, 'Lora application and font loading');
        const css = await popup.evaluate('appliedCssActive.body');
        assert.match(css, /font-family: "Lora";/);
        assert.doesNotMatch(css, /font-family: "Lora" !important/);
        record('Body Apply with remote font', body);

        if (desktop) {
            await popup.evaluate("document.getElementById('reset-body').click()");
            await until(() => popup.evaluate("!document.getElementById('reset-body').disabled && document.getElementById('body-font-display').textContent.trim() === 'Default'"), 'Body reset controls');
        } else {
            assert.equal(await popup.evaluate(`unapplyFontFromPage('body')`), true);
        }
        await until(() => page.evaluate(`getComputedStyle(document.querySelector('p')).fontFamily === ${JSON.stringify(originalFont)}`), 'Body unapply restores site font');
        record(desktop ? 'Body Reset restores site font and controls' : 'Body unapply restores site font', {font: originalFont});
        await page.evaluate(`(() => {
            document.getElementById('affo-mv3-fixture')?.remove();
            const article=document.createElement('article'); article.id='affo-mv3-fixture';
            for (const family of ['serif','sans-serif','monospace']) {
                const p=document.createElement('p'); p.id='probe-'+family;
                const container=document.createElement('div'); container.style.fontFamily=family;
                p.textContent='This is a sufficiently long paragraph for the font family walker to classify and replace during Chromium extension testing.';
                container.appendChild(p); article.appendChild(container);
            }
            document.body.appendChild(article);
        })()`);
        // Inherited site families classify each paragraph without an inline
        // declaration that would legitimately outrank ordinary CSS.
        for (const [type, font] of [['serif','Lora'],['sans','Inter'],['mono','Roboto Mono']]) {
            const result = await popup.evaluate(`applyThirdManInFont(${JSON.stringify(type)},{fontName:${JSON.stringify(font)},variableAxes:{}})`);
            assert.equal(result, true, `${type} Apply`);
        }
        const tmiCss = await popup.evaluate(`Object.fromEntries(['serif','sans','mono'].map(type=>[type,appliedCssActive[type]]))`);
        for (const css of Object.values(tmiCss)) assert.doesNotMatch(css, /font-family:[^;]+!important/);
        const tmi = await page.evaluate(`Array.from(document.querySelectorAll('#affo-mv3-fixture p')).map(p=>({id:p.id,type:p.dataset.affoFontType,font:getComputedStyle(p).fontFamily}))`);
        assert.equal(tmi.length,3);
        for (const [index,font] of ['Lora','Inter','Roboto Mono'].entries()) assert.ok(tmi[index].font.includes(font), JSON.stringify(tmi));
        record('TMI three-target Apply', { tmi });

        const workerTarget = await until(async () => (await targets()).find(target => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${extensionId}/`)), 'service worker');
        const worker = await attach(workerTarget);
        const rules = await worker.evaluate('browser.declarativeNetRequest.getDynamicRules()');
        assert.ok(rules.some(rule => rule.id === 81001 && rule.condition.requestDomains.includes('blocked.example')));
        record('Chromium JavaScript-blocking rule', { ruleCount: rules.length });
        if (desktop) {
            const { buildNamedWoff2 } = require('../tests/variable-font-fixture');
            const css = `@font-face { font-family: ScanTest; src: url("data:font/woff2;base64,${buildNamedWoff2().toString('base64')}"); }`;
            await popup.evaluate(`browser.storage.local.set({affoCustomFontsCss:${JSON.stringify(css)}})`);
            await until(() => popup.evaluate(`browser.runtime.sendMessage({type:'affoCatalog'}).then(items =>
                items.some(entry => entry.name === 'ScanTest'))`), 'custom font catalog');
            const scan = await popup.evaluate(`AFFOMessaging.inspectFont({type:'affoScanCustomFonts',names:['ScanTest']}).promise`);
            assert.equal(scan.incomplete, 0);
            const family = await popup.evaluate(`browser.runtime.sendMessage({type:'affoCatalogFamily',fontName:'ScanTest'})`);
            assert.equal(family.metadata.instances[0].name, 'Display Bold');
            assert.deepEqual(family.metadata.ranges.opsz, [9, 100]);
            record('Custom WOFF2 scan and saved axes in the MV3 service worker');
        }
        if (desktop) {
            // Replay X's stack without relying on X access or remote font downloads.
            await page.evaluate(`(async () => {
                const chirp = new FontFace('TwitterChirp', 'local(Arial), local(\"Liberation Sans\")', {unicodeRange:'U+0-FF'});
                document.fonts.add(chirp);
                await chirp.load();
                document.fonts.add(new FontFace('XEmojiOverrides', 'local(Arial)', {unicodeRange:'U+1F52B,U+1F1EE,U+1F1F7'}));
                const sample = document.createElement('p');
                sample.id = 'affo-x-stack';
                sample.textContent = 'NASA';
                sample.className = 'no-affo';
                sample.style.fontFamily = 'XEmojiOverrides, TwitterChirp, -apple-system, "system-ui", "Segoe UI", Roboto, "Geeza Pro", "Arial Hebrew", Helvetica, Arial, "Apple Color Emoji", "Noto Color Emoji", XEmojiFlags, "Segoe UI Emoji", "Twemoji Mozilla", sans-serif';
                document.body.append(sample);
            })()`);
        }
        const whatfont = await worker.evaluate(`handleAffoRuntimeMessage({type:'affoEnsureWhatFontScripts'},{tab:{id:${tabId}},frameId:0})`);
        assert.equal(whatfont.success, true);
        assert.equal(await page.evaluate(`!!document.getElementById('__whatfont_shadow_host')?.shadowRoot?.querySelector('.__whatfont_control')`), true);
        record('WhatFont activation', whatfont);
        if (desktop) {
            const tooltip = await page.evaluate(`(() => {
                document.getElementById('affo-x-stack').dispatchEvent(new MouseEvent('mousemove', {bubbles:true}));
                return document.getElementById('__whatfont_shadow_host').shadowRoot.querySelector('.__whatfont_tip').textContent;
            })()`);
            assert.equal(tooltip, 'TwitterChirp');
            record('WhatFont identifies TwitterChirp behind XEmojiOverrides');
        }

        const origins = await popup.evaluate(`(async()=>{
            const details={target:{tabId:${tabId}},css:'p { color: rgb(12, 34, 56) !important; }',origin:'USER'};
            await browser.scripting.insertCSS(details);
            const before=await AFFOMessaging.executeScript(browser,{target:details.target,func:()=>getComputedStyle(document.querySelector('p')).color});
            await browser.scripting.removeCSS(details);
            const after=await AFFOMessaging.executeScript(browser,{target:details.target,func:()=>getComputedStyle(document.querySelector('p')).color});
            return {before:before[0],after:after[0]};
        })()`);
        assert.equal(origins.before,'rgb(12, 34, 56)');
        assert.notEqual(origins.after,origins.before);
        record('USER-origin CSS insertion and removal', origins);

        await worker.evaluate(`insertTrackedSrouletteCss(${tabId},'serif','p { background-color: rgb(21, 43, 65) !important; }')`);
        await manager.send('ServiceWorker.enable');
        const version = await until(async () => manager.events.flatMap(event => event.method === 'ServiceWorker.workerVersionUpdated' ? event.params.versions : []).find(version => version.scriptURL.startsWith(`chrome-extension://${extensionId}/`)), 'worker version');
        assert.equal(await page.evaluate("getComputedStyle(document.querySelector('p')).backgroundColor"), 'rgb(21, 43, 65)', 'Tracked CSS was applied before stopping worker');
        const storedBeforeRestart = await worker.evaluate("browser.storage.local.get('affoApplyMap')");
        assert.ok(storedBeforeRestart.affoApplyMap['example.com'], 'Domain configuration exists before restart');
        await worker.evaluate('globalThis.__affoSmokeWorkerMarker = true');
        const stopEventOffset = manager.events.length;
        worker.close();
        await manager.send('ServiceWorker.stopWorker', {versionId:version.versionId});
        await until(() => manager.events.slice(stopEventOffset).some(event => event.method === 'ServiceWorker.workerVersionUpdated' && event.params.versions.some(item => item.versionId === version.versionId && item.runningStatus === 'stopped')), 'worker stopped');
        await popup.evaluate(`browser.runtime.sendMessage({type:'affoGetPageInfo'})`);
        const restartedTarget = await until(async () => (await targets()).find(target => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${extensionId}/`)), 'restarted worker');
        const restarted = await attach(restartedTarget);
        assert.equal(await restarted.evaluate('typeof globalThis.__affoSmokeWorkerMarker'), 'undefined', 'Worker global context was recreated');
        const persisted = await restarted.evaluate("browser.storage.local.get('affoApplyMap')");
        assert.deepEqual(persisted, storedBeforeRestart, 'Domain configuration survives worker restart');
        await restarted.evaluate(`removeTrackedSrouletteCss(${tabId},['serif'])`);
        const background = await page.evaluate(`getComputedStyle(document.querySelector('p')).backgroundColor`);
        assert.notEqual(background,'rgb(21, 43, 65)');
        record('Sroulette CSS removal after service-worker restart', {background, workerContextRecreated: true, domainConfigurationPreserved: true});
        const errors = await manager.evaluate(`new Promise(resolve=>chrome.developerPrivate.getExtensionInfo('${extensionId}',info=>resolve({runtime:info.runtimeErrors,manifest:info.manifestErrors})))`);
        const newErrors = errors.runtime.filter(error => !errorBaseline.some(previous => previous.id === error.id && previous.occurrences === error.occurrences));
        assert.equal(newErrors.length,0,JSON.stringify(newErrors));
        assert.equal(errors.manifest.length,0,JSON.stringify(errors.manifest));
        record('No new extension runtime or manifest errors', {preExistingRuntimeEntries:errorBaseline.length,runtime:newErrors,manifest:errors.manifest});
        report.passed = true;
    } catch (error) {
        report.passed = false; report.error = error.stack; throw error;
    } finally {
        clients.forEach(client=>client.close());
        fs.mkdirSync(path.dirname(output),{recursive:true});
        fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
        console.log(`Report: ${output}`);
    }
}
module.exports = { connect, until, runChromiumSmoke };
