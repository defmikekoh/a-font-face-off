/* global isAndroidEditor, favorites, sendMessageToTargetTab, switchMode, getTargetTabForPopup, getActiveOrigin, buildPayload, configsEqual, applyFontConfig, applyFont, AFFOMessaging, inspectFont, isCurrentFontLoadRequest, axisControls, generateFontControls */
(() => {
    'use strict';
    const el = id => document.getElementById(id);
    async function page(action, family) {
        const state = await sendMessageToTargetTab({ type: 'affoLineChange', action, family });
        if (state?.error) throw new Error(state.error);
        if (!state) throw new Error('Line Change needs a web page that AFFO can access.');
        return state;
    }
    let scope;
    let mappings = [];
    let highlighted = '';
    let busy = false;
    let selectedSource = '';
    let selectedPool = null;
    // Share the panel's request lifetime with replacement font loads.
    async function loadSourceAxes(request) {
        const source = selectedSource;
        const current = () => selectedSource === source && !selectedPool &&
            isCurrentFontLoadRequest('line', request) && el('line-font-display').textContent === 'Default';
        const container = el('line-axes-container');
        generateFontControls('line', null);
        if (!source) return;
        container.textContent = 'Reading page font axes…';
        try {
            const tab = await getTargetTabForPopup();
            if (!tab?.id) throw new Error('No target page');
            const [page] = await AFFOMessaging.executeScript(browser, {
                target: { tabId: tab.id },
                func: function(sourceName) {
                    const family = value => {
                        const match = String(value || '').trim().match(/^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]+))/);
                        return (match && (match[1] || match[2] || match[3]) || '').trim().toLowerCase();
                    };
                    const target = String(sourceName || '').trim().toLowerCase();
                    const rules = [], seen = new Set(), stylesheets = new Set();
                    const visit = (items, base) => {
                        for (const rule of items || []) {
                            if (rule.style && /^@font-face/i.test(rule.cssText || '') && family(rule.style.getPropertyValue('font-family')) === target) {
                                const cssText = String(rule.cssText || '');
                                if (!seen.has(cssText)) { seen.add(cssText); rules.push({ cssText, baseUrl: base || document.baseURI }); }
                            } else if (rule.cssRules) visit(rule.cssRules, base);
                        }
                    };
                    for (const sheet of document.styleSheets || []) {
                        if (sheet.href) stylesheets.add(sheet.href);
                        try { visit(sheet.cssRules || sheet.rules, sheet.href || document.baseURI); } catch (_) {}
                    }
                    for (const link of document.querySelectorAll('link[rel~="stylesheet"][href]')) stylesheets.add(link.href);
                    const capturedFontFaces = globalThis.AFFOGetCapturedPageFontFaces?.(sourceName) || [];
                    return { capturedFontFaces, fontFaceRules: rules, stylesheetUrls: [...stylesheets], pageUrl: location.href };
                },
                args: [source]
            });
            if (!current()) return;
            if (!page) throw new Error('Missing page font information');
            const metadata = await inspectFont('line', {
                type: 'affoInspectPageFontAxes', fontName: source,
                fontWeight: 400, fontStyle: 'normal', ...page
            });
            if (!current()) return;
            if (metadata?.success) {
                generateFontControls('line', null, axisControls(metadata));
            } else {
                container.textContent = 'Page font axes could not be verified.';
            }
        } catch {
            if (current()) container.textContent = 'Page font axes could not be verified.';
        }
    }

    function pickPoolConfig(data, pool) {
        const names = Array.isArray(data[ AFFOSroulette.getPoolStorageKey(pool) ]) ? data[ AFFOSroulette.getPoolStorageKey(pool) ] : [];
        const valid = names.map(name => data.affoFavorites && data.affoFavorites[name]).filter(config => config && config.fontName);
        return valid.length ? valid[Math.floor(Math.random() * valid.length)] : null;
    }

    function hasTargetSetting(target) {
        return !!target && (target.kind === 'sroulette' || !!target.fontName ||
            target.fontSize != null || target.fontSizeScale != null || target.lineHeight != null ||
            target.fontOpticalSizing || target.letterSpacing != null || target.fontWeight != null || target.fontStyle === 'italic' ||
            !!target.fontColor || Object.keys(target.variableAxes || {}).length > 0);
    }

    function getPreviewTarget() {
        return selectedPool ? { kind: 'sroulette', pool: selectedPool } : buildPayload('line');
    }

    function targetsEqual(saved, preview) {
        if (!saved || !preview) return false;
        if (saved.kind === 'sroulette' || preview.kind === 'sroulette') {
            return saved.kind === preview.kind && saved.pool === preview.pool;
        }
        return saved.fontSource === preview.fontSource && configsEqual(saved, preview);
    }

    function sourceList() { return el('line-source'); }

    function renderSources(families) {
        const list = sourceList();
        list.replaceChildren(...families.map(name => {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'line-source-option';
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', String(name === selectedSource));
            option.textContent = name;
            option.disabled = busy;
            option.onclick = () => run(async () => {
                selectedSource = name;
                renderSources(families);
                await sourceChanged();
            });
            return option;
        }));
    }

    function setSharedMode(mode) {
        const tab = el('shared-mode-tab');
        tab.dataset.mode = mode;
        tab.textContent = mode === 'line-change' ? 'Line Change' : 'Body Contact';
    }

    function updateButtons() {
        const source = selectedSource;
        const rule = mappings.find(item => item.source.toLowerCase() === source.toLowerCase());
        const replacing = !!rule;
        const noSub = replacing && targetsEqual(rule.target, getPreviewTarget());
        sourceList().setAttribute('aria-disabled', String(busy));
        sourceList().querySelectorAll('button').forEach(option => { option.disabled = busy; });
        el('line-source-name').textContent = source || 'Sub out';
        el('line-highlight').disabled = busy || !source;
        el('line-highlight').setAttribute('aria-pressed', String(!!source && highlighted === source));
        el('line-apply').textContent = noSub ? 'No Sub' : replacing ? 'Replace Sub ↓' : 'Add Sub ↓';
        el('line-apply').disabled = busy || !source || noSub;
        el('line-apply').classList.toggle('line-no-sub', noSub);
    }

    async function run(action) {
        if (busy) return;
        busy = true;
        updateButtons();
        el('line-status').textContent = '';
        try { await action(); }
        catch (error) { el('line-status').textContent = error.message; }
        finally { busy = false; updateButtons(); }
    }

    async function edit(source, target) {
        await navigator.locks.request('affo-apply-map-write', async () => {
            if (!scope || scope !== await getActiveOrigin()) throw new Error('The page scope changed. Reopen Line Change.');
            const { affoApplyMap = {} } = await browser.storage.local.get('affoApplyMap');
            const entry = affoApplyMap[scope] || {};
            if (entry.body || entry.serif || entry.sans || entry.mono || entry.sroulette) {
                throw new Error('This scope has other font settings. Reopen the popup to switch modes.');
            }
            const rules = (entry.lineChange || []).filter(rule => rule.source.toLowerCase() !== source.toLowerCase());
            if (target) rules.push({ source, target });
            if (rules.length) entry.lineChange = rules;
            else delete entry.lineChange;
            if (Object.keys(entry).length || scope.includes('/')) affoApplyMap[scope] = entry;
            else delete affoApplyMap[scope];
            await browser.storage.local.set({ affoApplyMap });
        });
        // Wait for the source tab to see this write before reading its rule list.
        const result = await sendMessageToTargetTab({ type: 'affoRefreshPathScope' });
        if (result?.success === false) throw new Error(result.error);
        await refresh();
    }

    async function selectSource() {
        const source = selectedSource;
        const rule = mappings.find(item => item.source.toLowerCase() === source.toLowerCase());
        selectedPool = rule?.target?.kind === 'sroulette' ? rule.target.pool : null;
        if (selectedPool) {
            await selectPool(selectedPool);
            return;
        }
        await selectFont(rule?.target || { fontName: 'Georgia', fontSource: 'local' });
        updateButtons();
    }

    async function selectPool(pool, data) {
        if (!AFFOSroulette.isPool(pool)) return;
        selectedPool = pool;
        el('line-font-controls').classList.add('sroulette-applied');
        el('line-font-display').textContent = AFFOSroulette.getPoolLabel(pool);
        el('line-font-display').dataset.affoSroulettePool = pool;
        el('line-font-display').classList.remove('placeholder');
        data ||= await favorites.getPoolData();
        const config = data.affoSubstackRoulette === false ? null : pickPoolConfig(data, pool);
        if (config) await applyFontConfig('line', config);
        el('line-font-controls').classList.add('sroulette-applied');
        el('line-font-name').textContent = AFFOSroulette.getPoolLabel(pool);
        el('line-font-display').textContent = AFFOSroulette.getPoolLabel(pool);
        el('line-font-display').dataset.affoSroulettePool = pool;
        updateButtons();
    }

    function clearPool() {
        selectedPool = null;
        el('line-font-controls').classList.remove('sroulette-applied');
        delete el('line-font-display').dataset.affoSroulettePool;
    }

    function selectFont(config) {
        clearPool();
        // Resetting the family to Default can leave the previous Sroulette
        // label in the preview until the next control event. Refresh it as
        // part of the family selection so parameter-only edits preview the
        // page's generic serif stack immediately.
        return applyFontConfig('line', config).then(() => {
            if (typeof applyFont === 'function') applyFont('line');
        });
    }

    async function refresh() {
        const state = await page('list');
        const selected = selectedSource;
        scope = state.scope;
        const automatic = state.ruleSource === 'substack';
        mappings = automatic ? [] : state.rules;
        el('line-substitutions-title').textContent = automatic ? 'Substack Roulette' : 'Substitutions';
        highlighted = state.highlightFamily;
        el('body-domain-display').textContent = scope;
        const desired = highlighted || selected || state.preferredFamily;
        selectedSource = state.families.includes(desired) ? desired : (state.families[0] || '');
        renderSources(state.families);
        el('line-rules').replaceChildren(...state.rules.map(rule => {
            const row = document.createElement('li');
            const label = rule.source + ' → ' + (rule.target.kind === 'sroulette' ? AFFOSroulette.getPoolLabel(rule.target.pool) : (rule.target.fontName || 'Default (parameters only)'));
            if (automatic) {
                row.textContent = label;
                return row;
            }
            const select = document.createElement('button');
            select.type = 'button';
            select.className = 'line-rule-select';
            select.textContent = label;
            select.setAttribute('aria-pressed', String(rule.source.toLowerCase() === selectedSource.toLowerCase()));
            select.onclick = () => run(async () => {
                selectedSource = rule.source;
                renderSources(state.families);
                await refreshRuleSelection();
                await selectSource();
                if (highlighted) highlighted = (await page('select', selectedSource)).highlightFamily;
                updateButtons();
            });
            const remove = document.createElement('button');
            remove.className = 'delete-favorite-btn';
            remove.textContent = '🗑️';
            remove.title = 'Remove substitution for ' + rule.source;
            remove.setAttribute('aria-label', remove.title);
            remove.onclick = () => run(() => edit(rule.source, null));
            row.append(select, remove);
            return row;
        }));
        await selectSource();
        if (!mappings.some(item => item.source.toLowerCase() === selectedSource.toLowerCase())) {
            const poolData = await favorites.getPoolData();
            if (AFFOSroulette.getValidPoolInfoFromData(poolData, 'serif').available) await selectPool('serif', poolData);
        }
        if (!state.families.length) el('line-status').textContent = 'No page text found.';
    }

    async function refreshRuleSelection() {
        el('line-rules').querySelectorAll('.line-rule-select').forEach(button => {
            const source = button.textContent.split(' → ')[0];
            button.setAttribute('aria-pressed', String(source.toLowerCase() === selectedSource.toLowerCase()));
        });
    }

    function setPanel(active) {
        for (const side of ['in', 'out']) {
            const grip = el('line-' + side + '-grip');
            const open = side === active;
            grip.setAttribute('aria-expanded', String(open));
            grip.classList.toggle('active', open);
            el(grip.getAttribute('aria-controls')).classList.toggle('visible', open);
        }
    }

    async function sourceChanged() {
        await selectSource();
        if (highlighted) highlighted = (await page('select', selectedSource)).highlightFamily;
    }

    function bind() {
        for (const type of ['input', 'change']) {
            el('line-font-controls').addEventListener(type, updateButtons);
        }
        const tab = el('shared-mode-tab');
        let timer;
        let held = false;
        const cancel = () => clearTimeout(timer);
        const alternate = () => switchMode(tab.dataset.mode === 'line-change' ? 'body-contact' : 'line-change');
        tab.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;
            held = false;
            timer = setTimeout(() => { held = true; alternate(); }, 550);
        });
        for (const type of ['pointerup','pointerleave','pointercancel']) tab.addEventListener(type, cancel);
        tab.addEventListener('contextmenu', event => event.preventDefault());
        tab.addEventListener('click', event => {
            if (held && event.detail) { event.stopImmediatePropagation(); held = false; }
        }, true);
        tab.addEventListener('keydown', event => {
            if (event.shiftKey && event.key === 'Enter') { event.preventDefault(); alternate(); }
        });
        for (const side of ['in', 'out']) {
            const grip = el('line-' + side + '-grip');
            grip.onclick = () => setPanel(grip.getAttribute('aria-expanded') === 'true' ? null : side);
        }
        el('line-apply').onclick = () => run(async () => {
            if (el('line-apply').classList.contains('line-no-sub')) return;
            const target = getPreviewTarget();
            if (!hasTargetSetting(target) || (target.kind === 'sroulette' && !AFFOSroulette.isPool(target.pool))) throw new Error('Choose a font or parameter to apply.');
            await edit(selectedSource, target);
        });
        el('line-highlight').onclick = () => run(async () => {
            highlighted = (await page('toggle', selectedSource)).highlightFamily;
            if (highlighted && document.documentElement.classList.contains('affo-mobile')) {
                const tab = await getTargetTabForPopup();
                if (window.sourceTabId && tab) await browser.tabs.update(tab.id, { active:true });
                if (!isAndroidEditor) window.close();
            }
        });
    }

    async function syncHighlight() {
        if (!highlighted) return;
        await run(async () => { highlighted = (await page('list')).highlightFamily; });
    }

    globalThis.AFFOLineChangePopup = { syncHighlight, setSharedMode, bind, closePanels: () => setPanel(null), selectPool, clearPool, selectFont, updateButtons, loadSourceAxes, open: () => run(async () => {
        scope = null;
        mappings = [];
        setPanel(null);
        selectedSource = '';
        for (const id of ['line-source','line-rules']) el(id).replaceChildren();
        await refresh();
    }) };
})();
