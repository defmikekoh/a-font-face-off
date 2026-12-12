// Line Change operates on the elements that own nonblank page text nodes.
(() => {
    'use strict';
    const painted = new Map();
    const highlightName = 'affo-line-change';
    let highlightFamily = '';
    let rules = [];
    let resolvedRules = [];
    let runtime;
    let scope;
    let markVisible = false;
    let clearButton;
    let pendingFrame;
    let pendingScan;
    const scanBudgetMs = 8;
    const android = /Android/i.test(navigator.userAgent);
    const scrollQuietMs = 150;
    let lastScroll = -Infinity;
    let scrollTimer;
    let preservedFonts = new Set();
    let ignoreCommentsDomains = [];
    const isChatGpt = AFFOSiteDetection.isChatGptHost(location.hostname);
    const isSubstack = AFFOSiteDetection.isSubstackDocument(document, location, window);
    const chatGptRootSelector = AFFOSiteDetection.CHATGPT_CONTENT_ROOT_SELECTOR;
    let chatGptScanRoots = [];
    const deckHints = ['summary', 'subtitle', 'dek', 'deck', 'standfirst', 'subheadline', 'excerpt'];
    const deckAttrs = ['id', 'class', 'data-testid', 'itemprop', 'name'];
    const toolbarSelector = '#affo-left-toolbar-iframe,#affo-quick-pick-overlay,#affo-unhide-icon';
    let pendingRoots = new Set();
    let additionsOnly = true;

    function affectsStyles(node) {
        return node.nodeType === 1 && (node.matches('style,link') || !!node.querySelector('style,link'));
    }

    function isTextEdit(record) {
        return record.type === 'characterData' || (record.type === 'childList' &&
            Array.from(record.addedNodes).every(node => node.nodeType === 3) &&
            Array.from(record.removedNodes).every(node => node.nodeType === 3));
    }

    const observer = new MutationObserver(records => {
        for (const record of records) {
            const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
            if (el?.closest(toolbarSelector)) continue;
            if (isChatGpt && !affectsChatGptContent(record)) continue;
            // Static UI subtrees cannot own replacements. Stylesheet changes
            // inside them can still affect text elsewhere on the page.
            if (!isChatGpt && el?.closest('nav,button,select,textarea') &&
                !el.closest('style,link') && !Array.from(record.addedNodes).some(affectsStyles) &&
                !Array.from(record.removedNodes).some(affectsStyles)) continue;

            const paragraph = el?.closest('p');
            if (!paragraph && !highlightFamily && !isChatGpt && document.body?.contains(el) &&
                !el.closest('style') && isTextEdit(record)) {
                // Reclassify the owner together with any painted inheritance
                // chain. This also handles a formerly blank owner gaining text.
                let root = el;
                for (let parent = el.parentElement; parent; parent = parent.parentElement) {
                    if (painted.has(parent)) root = parent;
                }
                schedule(root);
                continue;
            }
            // When an article section appends content, its new children are the
            // scan roots. Paragraph edits still include the paragraph's line box.
            if (!paragraph && !highlightFamily && !isChatGpt && record.type === 'childList' &&
                !record.removedNodes.length && document.body?.contains(el) &&
                !painted.has(el) && !hasPaintedAncestor(el)) {
                const added = Array.from(record.addedNodes);
                if (added.every(node => node.nodeType === 1 && !affectsStyles(node))) {
                    for (const node of added) schedule(node, true);
                    continue;
                }
            }
            // A painted ancestor can supply a replacement family to the paragraph.
            // Restore the entire inheritance chain in that case.
            if (!paragraph || highlightFamily || isChatGpt ||
                Array.from(record.removedNodes).some(node => node.nodeType === 1) ||
                el.closest('style') ||
                hasPaintedAncestor(paragraph)) {
                schedule();
                return;
            }
            schedule(paragraph);
        }
    });

    function hasPaintedAncestor(el) {
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
            if (painted.has(parent)) return true;
        }
        return false;
    }
    const normalize = name => name.toLowerCase();

    function isProtectedDropCap(el) {
        if (!el || /^(P|LI|BLOCKQUOTE)$/.test(el.tagName)) return false;
        if (el.matches('[style*="var(--drop-cap" i], [style*="initial-letter" i], [class~="drop-cap" i], [class~="dropcap" i], [class~="drop_cap" i], [data-testid*="drop-cap" i], [data-testid*="dropcap" i]')) return true;
        if (!el.hasAttribute('data-drop-cap') && !el.hasAttribute('data-dropcap')) return false;
        return !el.matches(':is([data-drop-cap], [data-dropcap]):has(> :is(p, li, blockquote) ~ :is(p, li, blockquote))');
    }

    function isArticleDeck(el) {
        if (!el || !/^(P|DIV)$/.test(el.tagName)) return false;
        const header = el.closest('article header');
        if (!header) return false;
        const hints = deckAttrs.map(attr => el.getAttribute(attr) || '').join(' ').toLowerCase();
        if (!deckHints.some(hint => hints.includes(hint))) return el.matches('#fullBleedHeaderContent header p');
        return el.tagName !== 'DIV' || el.querySelectorAll('p, li, blockquote, ul, ol').length <= 1;
    }

    function isExcluded(el, ancestorCache) {
        const wrapper = el.closest('p.button-wrapper');
        if (wrapper && (isSubstackShareOrGiftButton(wrapper) || (isSubstack && isSubstackPrimaryButtonText(el, wrapper)))) return true;
        if (el.closest('script,style,noscript,template,[data-affo-guard],.no-affo,#affo-quick-pick-overlay,h1,h2,h3,h4,h5,h6,nav,header,footer:not(article footer),aside,form,button,input,select,textarea,label,figcaption,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[role="dialog"],[aria-modal="true"],[role="toolbar"],[role="button"],[contenteditable]:not([contenteditable="false"]),[role="textbox"],.post-header,.main-menu,[class*="topBar"]')) return true;
        if (ignoreCommentsDomains.includes(location.hostname) && el.closest('.comments-page')) return true;
        const codeContainer = el.closest('[class~="hljs"],[class~="token"],[class~="prettyprint"],[class~="prettyprinted"],[class~="sourceCode"],[class~="wp-block-code"],[class~="wp-block-preformatted"],[class~="terminal"],[class*="language-"]');
        if (codeContainer && codeContainer !== document.documentElement && codeContainer !== document.body) return true;
        const classText = typeof el.className === 'string' ? el.className.toLowerCase() : '';
        if (/\b(nav|menu|header|footer|sidebar|toolbar|breadcrumb|caption|small-caps|smallcaps|smcp|widget|dropdown|modal|tooltip|advertisement|whatfont)\b/.test(classText)) return true;
        if (/(?:^|[-_])(byline|author|date|meta)(?:[-_]|$)/.test(classText)) return true;
        if (/whatfont/i.test(el.id || '')) return true;
        if (el.closest('[class*="drop-cap" i],[class~="dropcap" i],[class~="drop_cap" i],[data-drop-cap],[data-dropcap],[data-testid*="drop-cap" i],[data-testid*="dropcap" i]')) {
            let node = el;
            while (node && node !== document.body) { if (isProtectedDropCap(node)) return true; node = node.parentElement; }
        }
        const unchecked = [];
        let excluded = false;
        for (let node = el; node && node !== document.body; node = node.parentElement) {
            if (ancestorCache.has(node)) {
                excluded = ancestorCache.get(node);
                break;
            }
            unchecked.push(node);
            if (isArticleDeck(node) || getComputedStyle(node).position === 'fixed') {
                excluded = true;
                break;
            }
        }
        for (const node of unchecked) ancestorCache.set(node, excluded);
        return excluded;
    }

    function isSubstackPrimaryButtonText(el, wrapper) {
        const link = Array.from(wrapper.children).find(child => child.tagName === 'A' && child.classList.contains('button') && child.classList.contains('primary'));
        if (!link || !Array.from(link.children).some(child => child.tagName === 'SPAN')) return false;
        return el === link || link.contains(el) || el === wrapper;
    }

    function isSubstackShareOrGiftButton(wrapper) {
        const attrs = (wrapper.getAttribute('data-attrs') || '').toLowerCase();
        return attrs.includes('share') || attrs.includes('action=share') ||
            attrs.includes('give a gift subscription') || attrs.includes('gift=true');
    }

    function containsChatGptRoot(node) {
        return node.nodeType === 1 && (node.matches(chatGptRootSelector) || !!node.querySelector(chatGptRootSelector));
    }

    function affectsChatGptContent(record) {
        if (chatGptScanRoots.some(root => root.contains(record.target))) return true;
        // Ancestor visibility changes can reveal an already mounted main.
        if (record.type === 'attributes') return containsChatGptRoot(record.target);
        if (record.type !== 'childList') return false;
        return Array.from(record.addedNodes).some(containsChatGptRoot) ||
            Array.from(record.removedNodes).some(node => chatGptScanRoots.some(root => node.contains(root)));
    }

    function schedule(root, addition = false) {
        if (!root) pendingRoots = null;
        else if (pendingRoots) {
            pendingRoots.add(root);
            if (!addition) additionsOnly = false;
        }
        if (android && document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', queueFrame, { once: true });
            return;
        }
        queueFrame();
    }

    function collapseRoots(roots) {
        // Collapse nested roots once per batch, avoiding pairwise
        // comparisons when a feed appends hundreds of siblings.
        if (roots) {
            for (const root of roots) {
                for (let parent = root.parentElement; parent; parent = parent.parentElement) {
                    if (roots.has(parent)) {
                        roots.delete(root);
                        break;
                    }
                }
            }
        }
        return roots && [...roots].some(hasPaintedAncestor) ? null : roots;
    }

    function queueFrame() {
        if (pendingFrame || scrollTimer) return;
        pendingFrame = requestAnimationFrame(() => {
            pendingFrame = 0;
            const remaining = lastScroll + scrollQuietMs - performance.now();
            if (remaining > 0) {
                scrollTimer = setTimeout(() => {
                    scrollTimer = 0;
                    queueFrame();
                }, remaining);
                return;
            }
            if (!pendingScan) {
                const scopeRoots = collapseRoots(pendingRoots);
                pendingRoots = new Set();
                const inserted = additionsOnly;
                additionsOnly = true;
                if (android && rules.length && !highlightFamily && document.body) {
                    if (!scopeRoots && !painted.size) pendingScan = scanInitialPage();
                    // Only fresh additions can yield without showing original
                    // fonts between restoration and repaint of existing text.
                    else if (scopeRoots && inserted) pendingScan = scanSteps(false, scopeRoots, true);
                }
                if (!pendingScan) {
                    scan(false, scopeRoots);
                    return;
                }
            }
            // Observe page mutations between frames, but exclude our own writes.
            observer.disconnect();
            const deadline = performance.now() + scanBudgetMs;
            let step;
            do {
                step = pendingScan.next();
            } while (!step.done && performance.now() < deadline);
            if (step.done) pendingScan = null;
            else observePage();
            if (pendingScan || pendingRoots === null || pendingRoots.size) queueFrame();
        });
    }

    if (android) {
        window.addEventListener('scroll', () => {
            if (rules.length || highlightFamily) lastScroll = performance.now();
        }, { passive: true, capture: true });
    }

    function applyConfiguredRules() {
        // Coalesce startup storage and runtime callbacks. Clearing rules still
        // restores original styles immediately, even on a background page.
        pendingScan = null;
        if (android && rules.length && !painted.size && !highlightFamily &&
            (!runtime || !resolvedRules.length)) return;
        if (android && rules.length) schedule();
        else scan();
    }

    function restoreStyles(roots) {
        if (roots) {
            for (const root of roots) {
                restoreElement(root);
                for (const child of root.querySelectorAll('*')) restoreElement(child);
            }
        } else {
            for (const element of painted.keys()) restoreElement(element);
        }
    }

    function restoreElement(element) {
        const originals = painted.get(element);
        if (!originals) return;
        for (const [prop, original] of originals) {
            const style = element.style;
            if (style.getPropertyValue(prop) !== original.applied || style.getPropertyPriority(prop) !== 'important') continue;
            if (original.value) style.setProperty(prop, original.value, original.priority);
            else style.removeProperty(prop);
        }
        painted.delete(element);
    }

    function clearHighlight() {
        highlightFamily = '';
        scan();
    }

    function updateClearControl() {
        const frame = document.querySelector('#affo-left-toolbar-iframe');
        if (frame?.dataset.affoToolbarLoaded === 'true') {
            frame.contentWindow?.postMessage({ type: 'affoLineHighlight', active: !!highlightFamily }, browser.runtime.getURL('').replace(/\/$/, ''));
        }
        if (!highlightFamily || frame) {
            clearButton?.remove();
            clearButton = null;
        } else if (!clearButton && document.body) {
            clearButton = document.createElement('button');
            clearButton.dataset.affoGuard = '';
            clearButton.textContent = 'Clear highlight';
            clearButton.style.cssText = 'all:initial;position:fixed;bottom:16px;right:16px;z-index:2147483647;background:#fff;color:#172d29;padding:12px;border:1px solid;border-radius:6px;cursor:pointer;font:16px system-ui';
            clearButton.onclick = clearHighlight;
            document.body.appendChild(clearButton);
        }
    }

    function scan(list = false, roots = null) {
        pendingScan = null;
        pendingRoots = new Set();
        additionsOnly = true;
        document.removeEventListener('DOMContentLoaded', queueFrame);
        clearTimeout(scrollTimer);
        scrollTimer = 0;
        cancelAnimationFrame(pendingFrame);
        pendingFrame = 0;
        observer.disconnect();
        return scanSteps(list, roots, false).next().value;
    }

    // Synchronous callers drain this in one step. The initial Android pass
    // pauses at element boundaries and finishes source reads before any writes.
    function* scanInitialPage() {
        const firstParagraphs = new Set();
        if (!isChatGpt) {
            // Hit testing bounds the discovery cost even on very long articles.
            for (const x of [0.3, 0.7]) {
                for (const y of [0.1, 0.3, 0.5, 0.7, 0.9]) {
                    const paragraph = document.elementFromPoint(window.innerWidth * x, window.innerHeight * y)?.closest('p');
                    if (!paragraph || firstParagraphs.has(paragraph)) continue;
                    // A text-owning ancestor could itself be replaced. Classify
                    // that inheritance chain together in the normal page pass.
                    let independent = true;
                    for (let el = paragraph.parentElement; el; el = el.parentElement) {
                        if (el.tagName === 'P' || Array.from(el.childNodes).some(node =>
                            node.nodeType === 3 && node.data.trim())) {
                            independent = false;
                            break;
                        }
                    }
                    if (independent) firstParagraphs.add(paragraph);
                }
            }
        }
        if (firstParagraphs.size) yield* scanSteps(false, firstParagraphs, true, null, true);
        yield* scanSteps(false, null, true, firstParagraphs);
    }

    function* scanSteps(list, roots, chunked, alreadyScanned = null, firstBatch = false) {
        if (!alreadyScanned) restoreStyles(roots);
        const families = new Map();
        const familyCoverage = new Map();
        const active = !!(rules.length || highlightFamily);
        chatGptScanRoots = [];
        if ((active || list) && document.body) {
            const replacements = new Map(resolvedRules.map(rule => [normalize(rule.source), rule.target]));
            const stacks = new Map();
            const properties = new Map();
            function matchFamily(family) {
                if (stacks.has(family)) return stacks.get(family);
                const first = family.match(/^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]+))/);
                if (!first) return null;
                const name = (first[1] || first[2] || first[3]).trim().replace(/\\(["'\\])/g, '$1');
                const key = normalize(name);
                const stack = family.split(',').map(part => part.trim().replace(/["']/g, '').toLowerCase());
                const preserved = stack.some(part => preservedFonts.has(part));
                const config = preserved ? undefined : replacements.get(key);
                if (config && runtime && !properties.has(config)) {
                    const props = runtime.buildInlineFontProperties(config);
                    if (config.fontColor) props.color = config.fontColor;
                    properties.set(config, props);
                }
                const match = { name, key, preserved, config, props: properties.get(config) };
                stacks.set(family, match);
                return match;
            }
            const highlightKey = normalize(highlightFamily);
            const groups = new Map();
            const ancestorCache = new WeakMap();
            if (isChatGpt) chatGptScanRoots = AFFOSiteDetection.getVisibleChatGptContentRoots(document);
            for (const root of roots || (isChatGpt ? chatGptScanRoots : [document.body])) {
                const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                let node;
                while ((node = walker.nextNode())) {
                    if (chunked) yield;
                    const el = node.parentElement;
                    if (alreadyScanned?.size && alreadyScanned.has(el?.closest('p'))) continue;
                    if (!node.data.trim() || !el?.style) continue;
                    if (!groups.has(el)) {
                        if (isExcluded(el, ancestorCache)) continue;
                        groups.set(el, []);
                    }
                    groups.get(el).push(node);
                }
            }
            const ranges = [];
            const changes = new Map();
            // Finish all computed-style reads before changing an inherited family.
            for (const [el, nodes] of groups) {
                if (chunked) yield;
                const css = getComputedStyle(el);
                if (css.visibility !== 'visible') continue;
                if (!el.getClientRects().length) {
                    if (css.display !== 'contents') continue;
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    if (!range.getClientRects().length) continue;
                }
                const match = matchFamily(css.fontFamily);
                if (!match) continue;
                const { name, key, config, props } = match;
                if (list) {
                    families.set(key, name);
                    const readableCharacters = nodes.reduce((total, text) => total + (text.data.match(/\S/g) || []).length, 0);
                    const coverage = familyCoverage.get(key) || { name, characters: 0 };
                    coverage.characters += readableCharacters;
                    familyCoverage.set(key, coverage);
                }
                if (match.preserved) continue;
                if (props) {
                    // Scaling and inherited child overrides are per element.
                    const own = { ...props };
                    if (config.fontSizeScale != null) own['font-size'] = parseFloat(css.fontSize) * config.fontSizeScale / 100 + 'px';
                    changes.set(el, own);
                }
                if (highlightKey && key === highlightKey) {
                    for (const text of nodes) {
                        const range = document.createRange();
                        range.selectNodeContents(text);
                        ranges.push(range);
                    }
                }
            }
            // A paragraph can contain only inline text owners. Its own font still
            // contributes a line-box strut, so replace it when its original
            // family has a rule, even though it owns no direct text node.
            const paragraphs = new Set([...changes.keys()].map(el => el.closest('p')).filter(Boolean));
            for (const paragraph of paragraphs) {
                if (chunked) yield;
                if (changes.has(paragraph) || isExcluded(paragraph, ancestorCache)) continue;
                const props = matchFamily(getComputedStyle(paragraph).fontFamily)?.props;
                if (!props) continue;
                const lineBoxProps = {};
                if (props['font-family']) lineBoxProps['font-family'] = props['font-family'];
                if (props['line-height']) lineBoxProps['line-height'] = props['line-height'];
                if (Object.keys(lineBoxProps).length) changes.set(paragraph, lineBoxProps);
            }
            // Preserve inheritance across nested stacks. An unmatched child of a
            // changed text owner must retain its original size, color, and axes.
            for (const [el, props] of [...changes]) {
                for (const child of el.children) {
                    if (chunked) yield;
                    if (!child.style) continue;
                    const own = changes.get(child) || {};
                    let css;
                    for (const prop in props) {
                        if (prop in own) continue;
                        if (!css) {
                            if (isExcluded(child, ancestorCache)) break;
                            css = getComputedStyle(child);
                        }
                        own[prop] = css.getPropertyValue(prop);
                    }
                    if (css) changes.set(child, own);
                }
            }
            for (const [el, props] of changes) {
                if (chunked) yield;
                if (!el.isConnected) continue;
                const originals = new Map();
                for (const [prop, value] of Object.entries(props)) {
                    const original = { value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) };
                    el.style.setProperty(prop, value, 'important');
                    original.applied = el.style.getPropertyValue(prop);
                    originals.set(prop, original);
                }
                painted.set(el, originals);
            }
            if (highlightFamily) {
                const mark = new globalThis.Highlight();
                for (const range of ranges) mark.add(range);
                globalThis.CSS.highlights.set(highlightName, mark);
                markVisible = true;
            }
        }
        if (firstBatch) return;
        if (!highlightFamily && markVisible) {
            globalThis.CSS.highlights.delete(highlightName);
            markVisible = false;
        }
        updateClearControl();
        if (active) observePage();
        const preferredFamily = [...familyCoverage.values()]
            .sort((a, b) => b.characters - a.characters || a.name.localeCompare(b.name))[0]?.name || '';
        return { families: [...families.values()].sort(), preferredFamily, highlightFamily, rules, scope };
    }

    function observePage() {
        const attributeFilter = ['class', 'style', 'hidden'];
        if (isChatGpt) attributeFilter.push('role');
        observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter });
    }

    function configure(map, forceRefresh = false) {
        const key = globalThis.AFFOScopeUtils.resolveKey(map, location);
        const entry = map[key] || {};
        const next = entry.lineChange || [];
        const clear = highlightFamily && (scope !== key || entry.body || entry.serif || entry.sans || entry.mono || entry.sroulette);
        if (!forceRefresh && scope === key && !clear && JSON.stringify(next) === JSON.stringify(rules)) return;
        if (clear) highlightFamily = '';
        scope = key;
        rules = next;
        resolvedRules = next.filter(rule => rule.target && rule.target.kind !== 'sroulette');
        const poolRules = next.filter(rule => rule.target && rule.target.kind === 'sroulette');
        if (poolRules.length) {
            browser.storage.local.get(['affoSubstackRoulette', 'affoSubstackRouletteSerif', 'affoSubstackRouletteSans', 'affoFavorites']).then(data => {
                if (scope !== key || rules !== next) return;
                const materialized = poolRules.map(rule => {
                    const config = AFFOContentSroulette.pickFontConfig(data, rule.target.pool);
                    return config ? { source: rule.source, target: config } : null;
                }).filter(Boolean);
                resolvedRules = resolvedRules.concat(materialized);
                if (runtime) materialized.forEach(rule => runtime.loadFont(rule.target, 'line-change'));
                applyConfiguredRules();
            }).catch(() => {});
        }
        if (runtime) {
            for (const rule of resolvedRules) runtime.loadFont(rule.target, 'line-change');
        }
        applyConfiguredRules();
    }

    let viewportWidth = window.innerWidth;
    window.addEventListener('resize', () => {
        if (android && viewportWidth === window.innerWidth) return;
        viewportWidth = window.innerWidth;
        if (rules.length || highlightFamily) schedule();
    });
    globalThis.AFFOLineChange = {
        configure,
        clearHighlight,
        connect(helpers) {
            runtime = helpers;
            for (const rule of resolvedRules) runtime.loadFont(rule.target, 'line-change');
            if (rules.length) applyConfiguredRules();
        },
        get highlighting() { return !!highlightFamily; }
    };
    browser.runtime.onMessage.addListener((msg, sender, respond) => {
        if (msg.type !== 'affoLineChange') return;
        browser.storage.local.get('affoApplyMap').then(data => {
            configure(data.affoApplyMap || {});
            if (msg.action === 'toggle') highlightFamily = highlightFamily === msg.family ? '' : msg.family;
            if (msg.action === 'select') highlightFamily = msg.family;
            if (msg.action === 'clear') highlightFamily = '';
            respond(scan(true));
        }).catch(error => respond({ error: error.message }));
        return true;
    });
    browser.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.affoApplyMap) configure(changes.affoApplyMap.newValue || {});
        if (changes.affoPreservedFonts) {
            preservedFonts = new Set((changes.affoPreservedFonts.newValue || []).map(value => String(value || '').toLowerCase().trim()));
            schedule();
        }
        if (changes.affoIgnoreCommentsDomains) {
            ignoreCommentsDomains = changes.affoIgnoreCommentsDomains.newValue || [];
            schedule();
        }
    });
    globalThis.AFFOStartup.read().then(data => {
        preservedFonts = new Set((data.affoPreservedFonts || []).map(value => String(value || '').toLowerCase().trim()));
        ignoreCommentsDomains = data.affoIgnoreCommentsDomains || [];
        if (scope === undefined) configure(data.affoApplyMap || {});
    });
})();
