// Line Change operates on the elements that own nonblank page text nodes.
(() => {
    'use strict';
    // Each owned element has either a shared CSS token or inline snapshots.
    const painted = new Map();
    let styles;
    // Track the original family, including unmatched text. A list request must
    // never mistake a replacement font for a new source.
    const sources = new Map();
    // Park the source entries of an unchanged, closed section. Its
    // replacements stay in painted so rule changes can still restore them.
    const closedSections = new Map();
    const disclosureParents = new WeakSet();
    let sourcesReady = false;
    let sourceSummary;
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
    const startupQuietMs = 150;
    let waitedForMinerva = false;
    let lastGlobalChange = -Infinity;
    const android = /Android/i.test(navigator.userAgent);
    const scrollQuietMs = 150;
    let lastScroll = -Infinity;
    let resumeTimer;
    let preservedFonts = new Set();
    let ignoreCommentsDomains = [];
    const isChatGpt = AFFOSiteDetection.isChatGptHost(location.hostname);
    const isX = /(^|\.)x\.com$/i.test(location.hostname);
    const isWikipedia = location.hostname.endsWith('.wikipedia.org');
    const isSubstack = AFFOSiteDetection.isSubstackDocument(document, location, window);
    const chatGptRootSelector = AFFOSiteDetection.CHATGPT_CONTENT_ROOT_SELECTOR;
    let chatGptScanRoots = [];
    const deckHints = ['summary', 'subtitle', 'dek', 'deck', 'standfirst', 'subheadline', 'excerpt'];
    const deckAttrs = ['id', 'class', 'data-testid', 'itemprop', 'name'];
    const toolbarSelector = '#affo-left-toolbar-iframe,#affo-quick-pick-overlay,#affo-unhide-icon';
    const staticUI = 'nav,button,select,textarea';
    const excludedUI = 'h1,h2,h3,h4,h5,h6,nav,header,footer:not(article footer),aside,form,button,input,select,textarea,label,figcaption,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[role="dialog"],[aria-modal="true"],[role="toolbar"],[role="button"],[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
    const excludedOwners = 'script,style,noscript,template,[data-affo-guard],.no-affo,#affo-quick-pick-overlay,' +
        excludedUI + ',.post-header,.main-menu,[class*="topBar"]';
    const xExclusionAttributes = ['role', 'aria-modal', 'contenteditable'];
    let pendingRoots = new Set();
    let canYield = true;

    function affectsStyles(node) {
        return node.nodeType === 1 && (node.matches('style,link') || !!node.querySelector('style,link'));
    }

    function isCollapsed(el) {
        if (!el.hasAttribute('hidden')) return false;
        const css = getComputedStyle(el);
        // hidden="until-found" can return nonempty descendant client rects.
        // Respect pages that explicitly make a hidden element visible.
        return css.display === 'none' || css.contentVisibility === 'hidden';
    }

    // A closed disclosure still shows its first summary.
    function hiddenByDetails(node) {
        const parent = node.parentElement;
        return parent?.tagName === 'DETAILS' && !parent.open &&
            (node.nodeType !== 1 || !node.matches('summary:first-of-type'));
    }

    function insideCollapsed(root) {
        for (let el = root; el; el = el.parentElement) {
            if (isCollapsed(el) || hiddenByDetails(el)) return true;
        }
        return false;
    }

    function filterText(node) {
        if (hiddenByDetails(node)) return NodeFilter.FILTER_REJECT;
        if (node.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        return isCollapsed(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    }

    // A link can finish loading after the mutation that inserted it.
    document.addEventListener('load', event => {
        if (event.target.matches?.('link[rel~="stylesheet"]')) {
            invalidateList();
            if (rules.length || highlightFamily) schedule();
        }
    }, true);

    function isTextEdit(record) {
        return record.type === 'characterData' || (record.type === 'childList' &&
            Array.from(record.addedNodes).every(node => node.nodeType === 3) &&
            Array.from(record.removedNodes).every(node => node.nodeType === 3));
    }

    function reuseSection(el) {
        // An expanded child no longer has a hidden attribute. Remember its
        // ancestors so closing an outer disclosure still restores the subtree.
        if (!el.hasAttribute('hidden')) {
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
                disclosureParents.add(parent);
            }
        }
        if (!sourcesReady || pendingScan || pendingRoots?.size !== 0) return false;
        const entries = closedSections.get(el);
        if (entries) {
            if (el.hasAttribute('hidden') || insideCollapsed(el)) return false;
            closedSections.delete(el);
            for (const [owner, source] of entries) sources.set(owner, source);
        } else {
            // Nested sections can have independent reveal and inheritance state.
            if (el.getAttribute('hidden') !== 'until-found' || !isCollapsed(el) ||
                disclosureParents.has(el) || el.querySelector('details,[hidden="until-found" i]')) return false;
            const parked = [];
            for (const [owner, source] of sources) {
                if (!el.contains(owner)) continue;
                parked.push([owner, source]);
                sources.delete(owner);
            }
            if (!parked.length) return false;
            closedSections.set(el, parked);
        }
        sourceSummary = null;
        return true;
    }

    function isGestureOverlay(node) {
        return node.nodeType === 1 && node.matches('canvas,div.__NoScript_Theme__') &&
            !node.hasChildNodes() && node.style.position === 'fixed' && node.style.pointerEvents === 'none';
    }

    // X animates feed controls every frame. Compare parsed declarations so
    // simultaneous changes (including removal of our !important) still count.
    let scratchStyle;
    function withoutAnimation(cssText) {
        scratchStyle ??= document.createElement('div').style;
        scratchStyle.cssText = cssText || '';
        scratchStyle.removeProperty('transform');
        scratchStyle.removeProperty('opacity');
        return scratchStyle.cssText;
    }

    function detachedXBranch(node) {
        return node.nodeType === 1 && !node.isConnected &&
            (node.matches(excludedUI) || node.matches('article') || node.querySelector('article')) &&
            !affectsStyles(node);
    }

    const observer = new MutationObserver(records => {
        let reveal;
        for (const record of records) {
            const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
            if (el?.closest(toolbarSelector)) continue;
            // NoScript mounts gesture feedback beside <body> on each swipe.
            // Restoring original fonts for a full scan can shrink the document
            // long enough for Firefox to clamp the scroll position.
            if (record.type === 'childList' && el === document.documentElement &&
                [...record.addedNodes, ...record.removedNodes].every(isGestureOverlay)) continue;
            if (record.type === 'attributes' && el?.parentElement === document.documentElement &&
                isGestureOverlay(el)) continue;
            if (isChatGpt && !affectsChatGptContent(record)) continue;
            // Metadata, scripts and our own @font-face declarations do not
            // change the source families of existing text.
            if (record.type === 'childList' && el === document.head &&
                [...record.addedNodes, ...record.removedNodes].every(node =>
                    !affectsStyles(node) || node.matches('style[id^="affo-fontface-"]'))) continue;
            // Static UI subtrees cannot own replacements. Stylesheet changes
            // inside them can still affect text elsewhere on the page.
            // When a role changes, the target itself may have just become
            // excluded. Its old replacements and source counts need removal.
            const changesExclusion = isX && xExclusionAttributes.includes(record.attributeName);
            const uiRoot = changesExclusion ? el.parentElement : el;
            if (!isChatGpt && uiRoot?.closest(isX ? excludedUI : staticUI) &&
                !el.closest('style,link') && !Array.from(record.addedNodes).some(affectsStyles) &&
                !Array.from(record.removedNodes).some(affectsStyles)) continue;

            // Wikipedia animates its fundraising banner by changing classes
            // and inline styles. Its text can change without restyling the article.
            if (isWikipedia && !highlightFamily && record.type === 'attributes' &&
                (record.attributeName === 'class' || record.attributeName === 'style')) {
                const banner = el.closest('#centralNotice') || el.closest('.frb');
                if (banner && document.body?.contains(banner) && !hasPaintedAncestor(banner)) {
                    schedule(banner);
                    continue;
                }
            }
            const paragraph = el?.closest('p');
            // Scrolling can resize a reading progress indicator and toggle a
            // fixed reaction bar. Restoring the article's original fonts can
            // trigger another scroll event and keep the bar flashing.
            if (!paragraph && !highlightFamily && !isChatGpt &&
                ((record.attributeName === 'class' && el.matches('.fixed.bottom-0')) ||
                 (record.attributeName === 'style' && el.closest('[role="progressbar"]'))) &&
                document.body?.contains(el)) {
                schedule(inheritanceRoot(el));
                continue;
            }
            if (isX && !highlightFamily) {
                if (record.attributeName === 'style' &&
                    withoutAnimation(record.oldValue) === withoutAnimation(el.getAttribute('style'))) continue;
                // Keep global containers and stylesheets on the full scan path.
                // Include the paragraph strut and any owners supplying inherited
                // replacements, even when the changed node is a protected child.
                if ((changesExclusion || record.attributeName === 'class' || record.attributeName === 'style') &&
                    document.body?.contains(el) && el !== document.body && el.parentElement !== document.body &&
                    !el.matches('main,[role="main"],style,link')) {
                    schedule(inheritanceRoot(paragraph || el));
                    continue;
                }
                // Restore detached owners before X can recycle them. Moving a
                // connected branch or changing an inheritance chain needs a scan.
                if (!paragraph && record.type === 'childList' && record.removedNodes.length &&
                    !pendingScan && !closedSections.size && document.body?.contains(el) &&
                    !painted.has(el) && !hasPaintedAncestor(el) &&
                    Array.from(record.removedNodes).every(detachedXBranch) &&
                    Array.from(record.addedNodes).every(node => node.nodeType === 1 && !affectsStyles(node))) {
                    restoreStyles(record.removedNodes);
                    sourceSummary = null;
                    for (const node of record.addedNodes) schedule(node, true);
                    continue;
                }
            }
            if (!paragraph && !highlightFamily && !isChatGpt && record.type === 'attributes' &&
                (record.attributeName === 'hidden' || (record.attributeName === 'open' && el.tagName === 'DETAILS')) &&
                document.body?.contains(el) && !hasPaintedAncestor(el)) {
                if (record.attributeName === 'hidden' && reuseSection(el)) continue;
                // Restore only this branch on collapse. A newly revealed
                // branch without previous styles may yield between frames.
                const fresh = record.attributeName === 'hidden' && !el.hasAttribute('hidden') && !painted.has(el);
                if (fresh) reveal = el;
                schedule(el, fresh);
                continue;
            }
            if (!paragraph && !highlightFamily && !isChatGpt && document.body?.contains(el) &&
                !el.closest('style') && isTextEdit(record)) {
                // Reclassify the owner together with any painted inheritance
                // chain. This also handles a formerly blank owner gaining text.
                schedule(inheritanceRoot(el));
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
        // Start a single fresh reveal before the next paint. Wait until all
        // records are queued so a simultaneous edit can force a normal rescan.
        if (reveal && android && pendingFrame && !pendingScan && canYield &&
            pendingRoots?.size === 1 && pendingRoots.has(reveal) &&
            performance.now() - lastScroll >= scrollQuietMs && untrackedBranch(reveal)) {
            cancelAnimationFrame(pendingFrame);
            pendingScan = scanFreshContent(pendingRoots, true);
            pendingRoots = new Set();
            runFrame();
        }
    });

    function untrackedBranch(root) {
        // Bound synchronous work during mutation delivery. A tracked owner
        // needs the normal restore pass, including on a rapid close/reopen.
        if (painted.size + sources.size + closedSections.size > 512) return false;
        for (const map of [painted, sources, closedSections]) {
            for (const el of map.keys()) if (root.contains(el)) return false;
        }
        return true;
    }

    function inheritanceRoot(el) {
        let root = el;
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
            if (painted.has(parent)) root = parent;
        }
        return root;
    }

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
        if (el.closest(excludedOwners)) return true;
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

    function schedule(root, fresh = false) {
        if (!root) {
            pendingRoots = null;
            if (pendingScan) lastGlobalChange = performance.now();
        } else if (pendingRoots) {
            // An edit under a parked section invalidates the whole section,
            // including its saved family counts and inherited replacements.
            if (closedSections.size) {
                for (let el = root; el; el = el.parentElement) {
                    if (closedSections.has(el)) {
                        root = el;
                        fresh = false;
                    }
                }
            }
            pendingRoots.add(root);
            if (!fresh) canYield = false;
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

    function resumeAfter(delay) {
        resumeTimer = setTimeout(() => {
            resumeTimer = 0;
            queueFrame();
        }, delay);
    }

    function queueFrame() {
        if (pendingFrame || resumeTimer) return;
        pendingFrame = requestAnimationFrame(runFrame);
    }

    function runFrame() {
        pendingFrame = 0;
        const remaining = lastScroll + scrollQuietMs - performance.now();
        if (remaining > 0) {
            return resumeAfter(remaining);
        }
        if (!pendingScan) {
            const scopeRoots = collapseRoots(pendingRoots);
            pendingRoots = new Set();
            const fresh = canYield;
            canYield = true;
            if (android && rules.length && !highlightFamily && document.body) {
                if (scopeRoots ? fresh : !painted.size) pendingScan = scanFreshContent(scopeRoots);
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
            if (step.value === 'frame') break;
            // A timed yield leaves mutation observation active between polls.
            if (!step.done && step.value) {
                observePage();
                return resumeAfter(step.value);
            }
        } while (!step.done && performance.now() < deadline);
        if (step.done) pendingScan = null;
        else observePage();
        if (pendingScan || pendingRoots === null || pendingRoots.size) queueFrame();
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
            styles?.clear(painted);
            styles = null;
            closedSections.clear();
            sources.clear();
            for (const element of painted.keys()) restoreElement(element);
        }
    }

    function restoreElement(element) {
        closedSections.delete(element);
        sources.delete(element);
        const originals = painted.get(element);
        if (originals === undefined) {
            // cloneNode copies the marker but not the original family record.
            if (styles && element.hasAttribute(globalThis.AFFOLineStyles.marker)) {
                element.removeAttribute(globalThis.AFFOLineStyles.marker);
            }
            return;
        }
        if (typeof originals === 'string') {
            const marker = globalThis.AFFOLineStyles.marker;
            if (originals && element.getAttribute(marker) === originals) element.removeAttribute(marker);
            painted.delete(element);
            return;
        }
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

    function sourceState() {
        if (!sourceSummary) {
            const coverage = new Map();
            for (const { name, key, characters } of sources.values()) {
                const family = coverage.get(key) || { name, characters: 0 };
                family.characters += characters;
                coverage.set(key, family);
            }
            sourceSummary = summarize(coverage);
        }
        return { ...sourceSummary, highlightFamily, rules, scope };
    }

    function firstFamily(family) {
        const first = family.match(/^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]+))/);
        if (!first) return '';
        return (first[1] || first[2] || first[3]).trim().replace(/\\(["'\\])/g, '$1');
    }

    function summarize(coverage) {
        const ranked = [...coverage.values()]
            .sort((a, b) => b.characters - a.characters || a.name.localeCompare(b.name));
        return {
            families: ranked.map(family => family.name).sort(),
            preferredFamily: ranked[0]?.name || ''
        };
    }

    // When there are no substitutions, listing families needs only totals.
    // Keep no text nodes or element snapshots between popup openings.
    let idleSummary;
    let idleRequest;
    let idleExpiry;
    let idleRevision = 0;
    const idleObserver = new MutationObserver(invalidateList);
    function invalidateList() {
        idleRevision++;
        clearTimeout(idleExpiry);
        idleSummary = null;
        idleObserver.disconnect();
    }

    function textWalker(root) {
        return root.matches('details:not([open])') || root.querySelector('[hidden],details:not([open])')
            ? document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, filterText)
            : document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    }

    function visibleTextOwner(el, css) {
        if (css.visibility !== 'visible') return false;
        if (el.getClientRects().length) return true;
        if (css.display !== 'contents') return false;
        const range = document.createRange();
        range.selectNodeContents(el);
        return !!range.getClientRects().length;
    }

    async function listUnstyled(retry = true) {
        const revision = idleRevision;
        idleObserver.observe(document, { subtree: true, attributes: true, childList: true, characterData: true });
        const coverage = new Map();
        const stacks = new Map();
        const ancestors = new WeakMap();
        const owners = new WeakMap();
        const roots = isChatGpt ? AFFOSiteDetection.getVisibleChatGptContentRoots(document) : [document.body];
        let start = performance.now();
        let count = 0;
        for (const root of roots) {
            if (!root?.isConnected || insideCollapsed(root)) continue;
            const walker = textWalker(root);
            let node;
            while ((node = walker.nextNode())) {
                if (++count % 64 === 0 && performance.now() - start >= scanBudgetMs) {
                    if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
                    else await new Promise(resolve => setTimeout(resolve, 0));
                    if (rules.length || highlightFamily) return listSources();
                    start = performance.now();
                }
                const el = node.parentElement;
                if (!el?.style || !node.data.trim()) continue;
                if (!owners.has(el)) {
                    let family;
                    if (!isExcluded(el, ancestors)) {
                        const css = getComputedStyle(el);
                        if (visibleTextOwner(el, css)) {
                            const stack = css.fontFamily;
                            if (!stacks.has(stack)) {
                                const name = firstFamily(stack);
                                const key = normalize(name);
                                if (name && !coverage.has(key)) coverage.set(key, { name, characters: 0 });
                                stacks.set(stack, coverage.get(key));
                            }
                            family = stacks.get(stack);
                        }
                    }
                    owners.set(el, family);
                }
                const family = owners.get(el);
                if (family) family.characters += node.data.replace(/\s/g, '').length;
            }
        }
        if (revision !== idleRevision && retry) return listUnstyled(false);
        const summary = summarize(coverage);
        if (revision === idleRevision) {
            idleSummary = summary;
            idleExpiry = setTimeout(invalidateList, 15000);
        }
        return { ...summary, highlightFamily, rules, scope };
    }

    function listSources() {
        if (!rules.length && !highlightFamily && !painted.size) {
            if (idleSummary) return { ...idleSummary, highlightFamily, rules, scope };
            if (!idleRequest) idleRequest = listUnstyled().finally(() => { idleRequest = null; });
            return idleRequest;
        }
        if (!sourcesReady || pendingScan || !pendingRoots) return scan(true);
        if (pendingRoots.size) return scan(true, collapseRoots(pendingRoots));
        return sourceState();
    }

    function scan(list = false, roots = null) {
        pendingScan = null;
        pendingRoots = new Set();
        canYield = true;
        document.removeEventListener('DOMContentLoaded', queueFrame);
        clearTimeout(resumeTimer);
        resumeTimer = 0;
        cancelAnimationFrame(pendingFrame);
        pendingFrame = 0;
        observer.disconnect();
        return scanSteps({ list, roots }).next().value;
    }

    // Give visible paragraphs priority on Android startup and when a long
    // section is revealed. Never paint outside the queued branch.
    function* scanFreshContent(roots, reveal = false) {
        const branch = roots?.size === 1 ? roots.values().next().value : null;
        const previousCount = painted.size;
        if (!reveal) restoreStyles(roots);
        // Rapid collapse/reopen can leave existing replacements in the branch.
        // Keep their restoration and repaint in the same frame.
        const chunked = painted.size === previousCount;
        const firstParagraphs = new Set();
        function independent(paragraph) {
            // Measure text-owning ancestors and their children together.
            for (let el = paragraph.parentElement; el; el = el.parentElement) {
                if (el.tagName === 'P' || Array.from(el.childNodes).some(node =>
                    node.nodeType === 3 && node.data.trim())) return false;
            }
            return true;
        }
        if (chunked && !isChatGpt && (!roots || branch)) {
            // Start the section lead before hit testing the whole viewport.
            const lead = branch?.querySelector('p');
            if (reveal && lead && independent(lead)) {
                firstParagraphs.add(lead);
                yield* scanSteps({ roots: firstParagraphs, chunked: true, firstBatch: true, reveal: true });
                // Hit testing needs layout. Let the browser render the lead first.
                yield 'frame';
            }
            const visible = new Set();
            if (!roots || lead) {
                for (const x of [0.3, 0.7]) {
                    for (const y of [0.1, 0.3, 0.5, 0.7, 0.9]) {
                        const paragraph = document.elementFromPoint(window.innerWidth * x, window.innerHeight * y)?.closest('p');
                        if (!paragraph || firstParagraphs.has(paragraph) || (branch && !branch.contains(paragraph))) continue;
                        if (independent(paragraph)) {
                            firstParagraphs.add(paragraph);
                            visible.add(paragraph);
                        }
                    }
                }
            }
            if (visible.size) yield* scanSteps({ roots: visible, chunked: true, firstBatch: true });
        }
        // Mobile Wikipedia moves article text into collapsible sections after
        // parsing. Keep the viewport styled while the page builds those wrappers.
        if (!roots && !waitedForMinerva && isWikipedia &&
            document.body.matches('.skin-minerva.mf-collapsible-sections') &&
            document.querySelector('.mw-parser-output h2') && !document.querySelector('.mf-collapsible-content')) {
            waitedForMinerva = true;
            const deadline = performance.now() + 1500;
            while (performance.now() < deadline) {
                if (document.querySelector('.mf-collapsible-content') &&
                    performance.now() - lastGlobalChange >= startupQuietMs) break;
                yield 75;
            }
            // The main walk has not started. Fold setup mutations into it
            // instead of invalidating the first walk and spending the retry.
            if (!pendingRoots || pendingRoots.size) {
                pendingRoots = new Set();
                canYield = true;
                restoreStyles(null);
                if (firstParagraphs.size) yield* scanSteps({ roots: firstParagraphs, firstBatch: true });
            }
        }
        // Layout during the viewport pass can span several frames. Give the
        // main traversal its own quiet window before consuming the retry.
        if (!roots) lastGlobalChange = performance.now();
        const stale = yield* scanSteps({ roots, chunked, alreadyScanned: firstParagraphs, restartable: !roots });
        if (stale) {
            // A global change during startup invalidated the read phase. Only
            // the viewport has been painted. Refresh it atomically, then do
            // one budgeted pass instead of painting and restoring stale text.
            // Limit this to one restart so a busy page cannot starve the scan.
            pendingRoots = new Set();
            canYield = true;
            restoreStyles(null);
            if (firstParagraphs.size) yield* scanSteps({ roots: firstParagraphs, firstBatch: true });
            yield* scanSteps({ chunked: true, alreadyScanned: firstParagraphs });
        }
    }

    function* scanSteps({ list = false, roots = null, chunked = false,
        alreadyScanned = null, firstBatch = false, restartable = false, reveal = false }) {
        sourcesReady = false;
        sourceSummary = null;
        if (!alreadyScanned && !firstBatch) restoreStyles(roots);
        const active = !!(rules.length || highlightFamily);
        chatGptScanRoots = [];
        if ((active || list) && document.body) {
            if (!styles && runtime && resolvedRules.length) styles = globalThis.AFFOLineStyles.create(resolvedRules, runtime);
            const stacks = new Map();
            function matchFamily(family) {
                if (stacks.has(family)) return stacks.get(family);
                const name = firstFamily(family);
                if (!name) return null;
                const key = normalize(name);
                const stack = family.split(',').map(part => part.trim().replace(/["']/g, '').toLowerCase());
                const preserved = stack.some(part => preservedFonts.has(part));
                const target = preserved ? undefined : styles?.targets.get(key);
                const match = { name, key, preserved, target };
                stacks.set(family, match);
                return match;
            }
            const highlightKey = normalize(highlightFamily);
            const groups = new Map();
            const ancestorCache = new WeakMap();
            if (isChatGpt) chatGptScanRoots = AFFOSiteDetection.getVisibleChatGptContentRoots(document);
            for (const root of roots || (isChatGpt ? chatGptScanRoots : [document.body])) {
                if (!root.isConnected || insideCollapsed(root)) continue;
                const walker = textWalker(root);
                let node;
                while ((node = walker.nextNode())) {
                    if (chunked) yield;
                    // Coalesce a burst of page setup before spending the one
                    // retry. A long, obsolete traversal need not run to the end.
                    if (restartable && pendingRoots === null &&
                        performance.now() - lastGlobalChange >= startupQuietMs) return true;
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
            if (restartable && pendingRoots === null) return true;
            const ranges = [];
            const changes = new Map();
            // Finish all computed-style reads before changing an inherited family.
            for (const [el, nodes] of groups) {
                if (chunked) yield;
                const css = getComputedStyle(el);
                if (css.visibility !== 'visible') continue;
                // On reveal, test for a box without forcing layout of the entire section.
                if (reveal ? !el.checkVisibility() : !el.getClientRects().length) {
                    if (css.display !== 'contents') continue;
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    if (!range.getClientRects().length) continue;
                }
                const match = matchFamily(css.fontFamily);
                if (!match) continue;
                const { name, key, target } = match;
                const characters = nodes.reduce((total, text) => total + text.data.replace(/\s/g, '').length, 0);
                sources.set(el, { name, key, characters });
                if (match.preserved) continue;
                if (target) {
                    const { config, props } = target;
                    // Share the plan until an element needs its own values.
                    const own = config.fontSizeScale == null ? props :
                        { ...props, 'font-size': parseFloat(css.fontSize) * config.fontSizeScale / 100 + 'px' };
                    changes.set(el, { props: own, target });
                }
                if (highlightKey && key === highlightKey) {
                    for (const text of nodes) {
                        const range = document.createRange();
                        range.selectNodeContents(text);
                        ranges.push(range);
                    }
                }
            }
            // A paragraph and intermediate inline wrappers contribute their own
            // line boxes even when only a descendant owns text (p > a > u).
            // Match each wrapper independently before building inheritance guards.
            const boxes = new Set();
            for (const el of changes.keys()) {
                const block = el.closest('p,li');
                if (!block || el === block) continue;
                boxes.add(block);
                for (let parent = el.parentElement; parent !== block && parent?.matches('a,span,u,em,i,b,strong'); parent = parent.parentElement) {
                    if (boxes.has(parent)) break;
                    boxes.add(parent);
                }
            }
            for (const box of boxes) {
                if (chunked) yield;
                if (changes.has(box) || isExcluded(box, ancestorCache)) continue;
                const css = getComputedStyle(box);
                const target = matchFamily(css.fontFamily)?.target;
                if (!target) continue;
                const scale = target.config.fontSizeScale;
                const props = scale == null ? target.box :
                    { ...target.box, 'font-size': parseFloat(css.fontSize) * scale / 100 + 'px' };
                if (Object.keys(props).length) changes.set(box, { props, target, box: true });
            }
            // Preserve inheritance across nested stacks. An unmatched child of a
            // changed text owner must retain its original size, color, and axes.
            for (const [el, { props }] of [...changes]) {
                for (const child of el.children) {
                    if (chunked) yield;
                    if (!child.style || isCollapsed(child) || hiddenByDetails(child)) continue;
                    const change = changes.get(child) || { props: {} };
                    let css;
                    for (const prop in props) {
                        if (prop in change.props) continue;
                        if (!css) {
                            if (isExcluded(child, ancestorCache)) break;
                            css = getComputedStyle(child);
                            change.guard = {};
                        }
                        change.guard[prop] = css.getPropertyValue(prop);
                    }
                    if (css) {
                        change.props = { ...change.props, ...change.guard };
                        changes.set(child, change);
                    }
                }
            }
            if (restartable && pendingRoots === null) return true;
            for (const [el, change] of changes) {
                if (chunked) yield;
                if (!el.isConnected) continue;
                const token = styles.paint(el, change);
                if (token !== null) {
                    painted.set(el, token);
                    continue;
                }
                const originals = new Map();
                for (const [prop, value] of Object.entries(change.props)) {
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
        sourcesReady = active;
        const result = list ? sourceState() : undefined;
        if (!active) {
            sources.clear();
            sourceSummary = null;
        }
        return result;
    }

    function observePage() {
        const attributeFilter = ['class', 'style', 'hidden', 'open'];
        if (isChatGpt) attributeFilter.push('role');
        if (isX) attributeFilter.push(...xExclusionAttributes);
        observer.observe(document, {
            subtree: true, childList: true, characterData: true, attributes: true, attributeFilter,
            attributeOldValue: isX
        });
    }

    function configure(map, forceRefresh = false) {
        const key = globalThis.AFFOScopeUtils.resolveKey(map, location);
        const entry = map[key] || {};
        const next = entry.lineChange || [];
        const clear = highlightFamily && (scope !== key || entry.body || entry.serif || entry.sans || entry.mono || entry.sroulette);
        if (!forceRefresh && scope === key && !clear && JSON.stringify(next) === JSON.stringify(rules)) return;
        if (clear) highlightFamily = '';
        invalidateList();
        const canUpdate = !forceRefresh && scope === key && !highlightFamily && sourcesReady &&
            !pendingScan && pendingRoots?.size === 0 && !pendingFrame && !resumeTimer &&
            !rules.some(rule => rule.target?.kind === 'sroulette');
        if (scope === undefined && next.length && location.hostname === 'www.thedeepview.com' &&
            location.pathname.startsWith('/articles/') && document.readyState !== 'complete') {
            const script = document.createElement('script');
            script.src = browser.runtime.getURL('page-deepview-scroll.js');
            script.setAttribute('data-affo-guard', '');
            script.onload = script.onerror = () => script.remove();
            document.documentElement.appendChild(script);
        }
        const refreshFonts = forceRefresh || scope !== key;
        scope = key;
        rules = next;
        runtime?.scheduleFontCleanup();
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
            for (const rule of resolvedRules) runtime.loadFont(rule.target, 'line-change', refreshFonts);
        }
        if (canUpdate && !poolRules.length && styles?.update(resolvedRules)) return;
        applyConfiguredRules();
    }

    let viewportWidth = window.innerWidth;
    window.addEventListener('resize', () => {
        if (android && viewportWidth === window.innerWidth) return;
        viewportWidth = window.innerWidth;
        invalidateList();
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
        hasTarget(config) { return resolvedRules.some(rule => rule.target === config); },
        get activeFamilies() { return resolvedRules.map(rule => rule.target.fontName); },
        get highlighting() { return !!highlightFamily; }
    };
    browser.runtime.onMessage.addListener((msg, sender, respond) => {
        if (msg.type !== 'affoLineChange') return;
        browser.storage.local.get('affoApplyMap').then(data => {
            configure(data.affoApplyMap || {});
            if (msg.action === 'toggle') highlightFamily = highlightFamily === msg.family ? '' : msg.family;
            if (msg.action === 'select') highlightFamily = msg.family;
            if (msg.action === 'clear') highlightFamily = '';
            if (msg.action !== 'list') invalidateList();
            return msg.action === 'list' ? listSources() : scan(true);
        }).then(respond).catch(error => respond({ error: error.message }));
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
            invalidateList();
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
