/* css-generators.js — CSS generation functions for all three modes.
 *
 * Depends on: config-utils.js (REGISTERED_AXES, getEffective*, buildAllAxisSettings)
 *
 * In the browser this file is loaded as a plain <script> before popup.js.
 * In Node (test runner) we export via module.exports so tests can require().
 */

// ── Constants ─────────────────────────────────────────────────────────────────

const GUARD_EXCLUDE = ':not([data-affo-guard]):not([data-affo-guard] *)';
const POST_HEADER_EXCLUDE = ':not(.post-header):not(.post-header *)';
const ARTICLE_DECK_HINTS = ['summary', 'subtitle', 'dek', 'deck', 'standfirst', 'subheadline', 'excerpt'];
const ARTICLE_DECK_ATTRS = ['id', 'class', 'data-testid', 'itemprop', 'name'];
const ARTICLE_DECK_STRUCTURAL_SELECTORS = ['#fullBleedHeaderContent header p'];
const DROP_CAP_MATCH_SELECTOR = [
    '[style*="var(--drop-cap" i]',
    '[style*="initial-letter" i]',
    '[class~="drop-cap" i]',
    '[class~="dropcap" i]',
    '[class~="drop_cap" i]',
    '[data-drop-cap]',
    '[data-dropcap]',
    '[data-testid*="drop-cap" i]',
    '[data-testid*="dropcap" i]'
].join(', ');
const DROP_CAP_TEXT_HOST_SELECTOR = ':is(p, li, blockquote)';
// Some publishers put data-dropcap on the entire story-body wrapper rather than
// on the decorative initial itself. Two direct prose siblings are a strong
// signal that the matched node is a content container, while a dedicated
// drop-cap wrapper (including one around a single paragraph) stays protected.
const DROP_CAP_LAYOUT_CONTAINER_SELECTOR = ':is([data-drop-cap], [data-dropcap]):has(> :is(p, li, blockquote) ~ :is(p, li, blockquote))';
const PROTECTED_DROP_CAP_SELECTOR = `:is(${DROP_CAP_MATCH_SELECTOR}):not(${DROP_CAP_TEXT_HOST_SELECTOR}):not(${DROP_CAP_LAYOUT_CONTAINER_SELECTOR})`;
const DROP_CAP_EXCLUDE = `:not(${PROTECTED_DROP_CAP_SELECTOR}):not(${PROTECTED_DROP_CAP_SELECTOR} *)`;
const HEADING_SELECTOR = ':is(h1, h2, h3, h4, h5, h6)';
const HEADING_TREE_EXCLUDE = `:not(${HEADING_SELECTOR}):not(${HEADING_SELECTOR} *)`;
const UI_SUBTREE_EXCLUDE = ':not(nav):not(nav *):not(footer):not(footer *):not(aside):not(aside *):not(form):not(form *):not([role="navigation"]):not([role="navigation"] *):not([role="banner"]):not([role="banner"] *):not([role="contentinfo"]):not([role="contentinfo"] *):not([role="complementary"]):not([role="complementary"] *)';
const SUBSTACK_BUTTON_EXCLUDE_SELECTOR = 'p.button-wrapper[data-attrs*="Share"], p.button-wrapper[data-attrs*="action=share"], p.button-wrapper[data-attrs*="Give a gift subscription"], p.button-wrapper[data-attrs*="gift=true"]';
const SUBSTACK_BUTTON_EXCLUDE = `:not(:is(${SUBSTACK_BUTTON_EXCLUDE_SELECTOR})):not(:is(${SUBSTACK_BUTTON_EXCLUDE_SELECTOR}) *)`;
const BODY_CODE_EXCLUDE = ':not(pre):not(pre *):not(code):not(code *):not(kbd):not(kbd *):not(samp):not(samp *):not(tt):not(tt *)';
const CHATGPT_CONTENT_SELECTOR = 'body :is(main, [role="main"])';
const CHATGPT_UI_SELECTOR = 'header, [role="toolbar"], [role="button"], [contenteditable]:not([contenteditable="false"]), [role="textbox"], input, select, textarea, label, [role="dialog"], [aria-modal="true"]';
const CHATGPT_UI_EXCLUDE = ':not(:is(' + CHATGPT_UI_SELECTOR + ')):not(:is(' + CHATGPT_UI_SELECTOR + ') *)';

function getIgnoreCommentsExclude(ignoreComments) {
    if (!ignoreComments) return '';
    return ':not(.comments-page):not(.comments-page *)';
}

const ARTICLE_DECK_SELECTOR = buildArticleDeckSelector();

function buildArticleDeckSelector() {
    const hintSelectors = [];
    ARTICLE_DECK_ATTRS.forEach((attr) => {
        ARTICLE_DECK_HINTS.forEach((hint) => {
            hintSelectors.push(`[${attr}*="${hint}" i]`);
        });
    });
    // Firefox can reject non-header nodes before testing the 35 attribute hints.
    const hintedDeckSelector = `:is(article header :is(p, div)):is(${hintSelectors.join(', ')})`;
    return `:is(${[hintedDeckSelector].concat(ARTICLE_DECK_STRUCTURAL_SELECTORS).join(', ')})`;
}

function getArticleDeckExclude() {
    const selector = ARTICLE_DECK_SELECTOR;
    return `:not(${selector}):not(${selector} *)`;
}

function appendDropCapExclude(selector) {
    return selector + DROP_CAP_EXCLUDE;
}

function joinDropCapExcludedSelectors(selectors) {
    return selectors.map(appendDropCapExclude).join(', ');
}

function appendTmiTextExclude(selector) {
    return selector + HEADING_TREE_EXCLUDE + getArticleDeckExclude() + DROP_CAP_EXCLUDE;
}

function joinTmiTextExcludedSelectors(selectors) {
    return selectors.map(appendTmiTextExclude).join(', ');
}

function appendAnchorColorExclude(selector) {
    return selector + ':not(a):not(a *):not(:has(a))';
}

function joinAnchorColorExcludedSelectors(selectors) {
    return selectors.map(appendAnchorColorExclude).join(', ');
}

function isHostOrSubdomain(hostname, root) {
    const host = String(hostname || '').toLowerCase();
    const normalizedRoot = String(root || '').toLowerCase();
    return host === normalizedRoot || host.endsWith(`.${normalizedRoot}`);
}

function getGeneratorHostname(explicitHostname) {
    if (explicitHostname) return explicitHostname;
    return (typeof window !== 'undefined' && window.currentTabHostname) || '';
}

function isChatGptHostname(hostname) {
    return isHostOrSubdomain(getGeneratorHostname(hostname), 'chatgpt.com');
}

function buildBodyScopedSelector(exclude, hostname) {
    if (isChatGptHostname(hostname)) {
        return `${CHATGPT_CONTENT_SELECTOR} *${exclude}${CHATGPT_UI_EXCLUDE}`;
    }
    return `body ${exclude}`;
}

function buildBodyGeneralSelector(scopedSelector, hostname) {
    return isChatGptHostname(hostname) ? scopedSelector : `body, ${scopedSelector}`;
}

function buildBodySemanticSelector(selector, hostname) {
    return isChatGptHostname(hostname)
        ? `${CHATGPT_CONTENT_SELECTOR} ${selector}${CHATGPT_UI_EXCLUDE}`
        : `body ${selector}`;
}

// ── Utility ──────────────────────────────────────────────────────────────────

function affoDebugLog() {
    if (globalThis.AFFO_DEBUG === true) console.log.apply(console, arguments);
}

function formatAxisValue(axis, value) {
    switch (axis) {
        case 'wdth':
            return value + '%';
        case 'opsz':
            return value + 'pt';
        case 'slnt':
            return value + '°';
        default:
            return value;
    }
}

function buildItalicProps(payload, imp, weightOverride) {
    const props = [`font-style: italic${imp}`];
    if (weightOverride) props.push(`font-weight: ${weightOverride}${imp}`);

    if (payload.variableAxes && Object.keys(payload.variableAxes).length > 0) {
        const axes = { ...payload.variableAxes };
        // Force true italic via ital axis when the payload already has it.
        if (axes.ital !== undefined) axes.ital = 1;
        // Release an upright override so font-style can choose a supported
        // italic/oblique face or axis value instead of guessing a slant angle.
        if (axes.slnt !== undefined && Number(axes.slnt) === 0) delete axes.slnt;
        // Override weight for bold-italic
        if (weightOverride && axes.wght !== undefined) axes.wght = weightOverride;

        const settings = Object.entries(axes)
            .filter(([, v]) => isFinite(Number(v)))
            .map(([axis, value]) => `"${axis}" ${value}`)
            .join(', ');
        props.push(`font-variation-settings: ${settings || 'normal'}${imp}`);
    }
    return props;
}

function buildBoldAxisSettings(payload, weightOverride) {
    const axes = {};
    if (payload.variableAxes) {
        Object.entries(payload.variableAxes).forEach(([axis, value]) => {
            if (isFinite(Number(value))) {
                axes[axis] = Number(value);
            }
        });
    }
    axes.wght = Number(weightOverride);
    return Object.entries(axes).map(([axis, value]) => `"${axis}" ${value}`);
}

function getSiteSpecificRules(fontType, otherProps, hostname) {
    if (hostname && hostname.includes('wikipedia.org')) {
        return `html.mf-font-size-clientpref-small body.skin-minerva .content p[data-affo-font-type="${fontType}"], html.mf-font-size-clientpref-small body.skin-minerva .content span[data-affo-font-type="${fontType}"], html.mf-font-size-clientpref-small body.skin-minerva .content li[data-affo-font-type="${fontType}"] { ${otherProps.join('; ')}; }`;
    }
    return null;
}

function buildThirdManInTextSelector(fontType) {
    return joinTmiTextExcludedSelectors([
        `html body div[data-affo-font-type="${fontType}"]`,
        `html body blockquote[data-affo-font-type="${fontType}"]`,
        `html body p[data-affo-font-type="${fontType}"]`,
        `html body span[data-affo-font-type="${fontType}"]`,
        `html body a[data-affo-font-type="${fontType}"]:not(.footnote-anchor)`,
        `html body em[data-affo-font-type="${fontType}"]`,
        `html body i[data-affo-font-type="${fontType}"]`,
        `html body td[data-affo-font-type="${fontType}"]`,
        `html body th[data-affo-font-type="${fontType}"]`,
        `html body li[data-affo-font-type="${fontType}"]`,
        `html body p[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body span[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body td[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body th[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body li[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body div[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body blockquote[data-affo-font-type="${fontType}"] a:not(.footnote-anchor)`,
        `html body p[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body span[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body a[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body td[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body th[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body li[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body div[data-affo-font-type="${fontType}"] :where(em, i)`,
        `html body blockquote[data-affo-font-type="${fontType}"] :where(em, i)`
    ]);
}

function buildThirdManInColorSelector(fontType) {
    return joinAnchorColorExcludedSelectors([
        `html body div[data-affo-font-type="${fontType}"]`,
        `html body blockquote[data-affo-font-type="${fontType}"]`,
        `html body p[data-affo-font-type="${fontType}"]`,
        `html body span[data-affo-font-type="${fontType}"]`,
        `html body em[data-affo-font-type="${fontType}"]`,
        `html body i[data-affo-font-type="${fontType}"]`,
        `html body td[data-affo-font-type="${fontType}"]`,
        `html body th[data-affo-font-type="${fontType}"]`,
        `html body li[data-affo-font-type="${fontType}"]`
    ].map(appendTmiTextExclude));
}

// ── Face-off mode CSS (generateBodyCSS) ──────────────────────────────────────

function generateBodyCSS(payload, aggressive, ignoreComments, hostname) {
    if (!payload) return '';

    const imp = aggressive ? ' !important' : '';
    const hasAnyProperties = payload.fontName || payload.fontSize || payload.lineHeight || payload.letterSpacing != null || payload.fontOpticalSizing || payload.fontWeight || payload.fontStyle || payload.fontColor || (payload.variableAxes && Object.keys(payload.variableAxes).length > 0);
    if (!hasAnyProperties) return '';

    // Body Contact CSS selector (broad selector targeting all body text, including bold elements for font-family)
    const commentExclude = getIgnoreCommentsExclude(ignoreComments);
    const articleDeckExclude = getArticleDeckExclude();
    const bodyExclude = ':not(h1):not(h2):not(h3):not(h4):not(h5):not(h6):not(button):not(button *):not(input):not(select):not(textarea):not(header):not(label):not(.code):not(.hljs):not(.token):not(.monospace):not(.mono):not(.terminal):not([class^="language-"]):not([class*=" language-"]):not(.prettyprint):not(.prettyprinted):not(.sourceCode):not(.wp-block-code):not(.wp-block-preformatted):not(.small-caps):not(.smallcaps):not(.smcp):not(.sc):not(.site-header):not(.sidebar):not(.toc):not([class*="byline"]):not([class*="author"]):not([class*="widget"]):not([class*="whatfont"]):not([id*="whatfont"])' + BODY_CODE_EXCLUDE + UI_SUBTREE_EXCLUDE + SUBSTACK_BUTTON_EXCLUDE + POST_HEADER_EXCLUDE + commentExclude + articleDeckExclude + DROP_CAP_EXCLUDE + GUARD_EXCLUDE;
    const bodySelectorBase = buildBodyScopedSelector(bodyExclude, hostname);
    const sel = buildBodyGeneralSelector(bodySelectorBase, hostname);
    const colorSel = buildBodyScopedSelector(bodyExclude + ':not(a):not(a *):not(:has(a))', hostname);
    // Weight-specific selector excludes bold elements so their weight can be overridden separately
    const weightExclude = bodyExclude + ':not(strong):not(b)';
    const weightSel = buildBodyGeneralSelector(buildBodyScopedSelector(weightExclude, hostname), hostname);

    const decl = [];

    if (payload.fontName) {
        decl.push(`font-family:"${payload.fontName}"${imp}`);
    }

    if (payload.fontSize !== null && payload.fontSize !== undefined) {
        decl.push(`font-size:${payload.fontSize}px${imp}`);
    }
    if (payload.lineHeight !== null && payload.lineHeight !== undefined) {
        decl.push(`line-height:${payload.lineHeight}${imp}`);
    }
    if (payload.letterSpacing != null && isFinite(payload.letterSpacing)) {
        decl.push(`letter-spacing:${payload.letterSpacing}em${imp}`);
    }
    // Registered axes → high-level CSS properties
    if (payload.fontOpticalSizing) decl.push(`font-optical-sizing:${payload.fontOpticalSizing}${imp}`);
    const effectiveWdth = getEffectiveWidth(payload);
    if (effectiveWdth !== null) {
        decl.push(`font-stretch:${effectiveWdth}%${imp}`);
    }
    const requestedStyle = getRequestedFontStyle(payload);
    if (requestedStyle !== null) decl.push(`font-style:${requestedStyle}${imp}`);
    // All axes in font-variation-settings (bypasses @font-face descriptor clamping)
    const allAxes = buildAllAxisSettings(payload);
    const boldAxes = buildBoldAxisSettings(payload, 700);
    if (allAxes.length > 0) {
        decl.push(`font-variation-settings:${allAxes.join(', ')}${imp}`);
    }

    let css = decl.length > 0 ? `${sel}{${decl.join('; ')};}` : '';
    if (payload.fontColor) {
        css += (css ? '\n' : '') + `${colorSel}{color:${payload.fontColor}${imp};}`;
    }

    const effectiveWt = getRequestedCssWeight(payload);
    if (effectiveWt !== null) {
        let weightRule = `font-weight:${effectiveWt}${imp}`;
        if (allAxes.length > 0) {
            weightRule += `; font-variation-settings:${allAxes.join(', ')}${imp}`;
        }
        css += '\n' + weightSel + `{${weightRule};}`;
    }

    // Bold override — font-weight only; stretch/style inherit from parent
    if (effectiveWt !== null) {
        let boldRule = `font-weight: 700${imp}`;
        if (boldAxes.length > 0) {
            boldRule += `; font-variation-settings: ${boldAxes.join(', ')}${imp}`;
        }
        const boldSelector = joinDropCapExcludedSelectors([
            buildBodySemanticSelector('strong', hostname),
            buildBodySemanticSelector('b', hostname)
        ]);
        css += `\n${boldSelector} { ${boldRule}; }`;
    }

    // Italic rule — ensure <em>/<i> render true italic with correct axis values
    if (payload.fontName) {
        const italicProps = buildItalicProps(payload, imp);
        css += `\n${appendDropCapExclude(buildBodySemanticSelector(':where(em, i)', hostname))} { ${italicProps.join('; ')}; }`;
        // Bold-italic rule
        const boldItalicProps = buildItalicProps(payload, imp, 700);
        css += `\n${appendDropCapExclude(buildBodySemanticSelector(':where(strong, b) :where(em, i)', hostname))} { ${boldItalicProps.join('; ')}; }`;
    }

    return css;
}

// ── Body Contact mode CSS ────────────────────────────────────────────────────

function generateBodyContactCSS(payload, aggressive, ignoreComments, hostname) {
    if (!payload) return '';

    const imp = aggressive ? ' !important' : '';
    const lines = [];

    if (payload.fontFaceRule) {
        lines.push(payload.fontFaceRule);
    }

    const commentExclude = getIgnoreCommentsExclude(ignoreComments);
    const articleDeckExclude = getArticleDeckExclude();
    const bodyContactExclude = ':not(h1):not(h2):not(h3):not(h4):not(h5):not(h6):not(.no-affo):not([class*="byline"]):not([class*="subtitle"]):not([role="dialog"]):not([role="dialog"] *):not(button):not(button *)' + BODY_CODE_EXCLUDE + UI_SUBTREE_EXCLUDE + SUBSTACK_BUTTON_EXCLUDE + POST_HEADER_EXCLUDE + commentExclude + articleDeckExclude + DROP_CAP_EXCLUDE + GUARD_EXCLUDE;
    const bodyContactSelectorBase = buildBodyScopedSelector(bodyContactExclude, hostname);
    const selector = buildBodyGeneralSelector(bodyContactSelectorBase, hostname);
    const colorSelector = buildBodyScopedSelector(bodyContactExclude + ':not(a):not(a *):not(:has(a))', hostname);
    const weightExclude = bodyContactExclude + ':not(strong):not(b)';
    const weightSelector = buildBodyGeneralSelector(buildBodyScopedSelector(weightExclude, hostname), hostname);
    let styleRule = `${selector} {`;
    let hasStyleRuleProps = false;

    if (payload.fontName) {
        styleRule += ` font-family: "${payload.fontName}"${imp};`;
        hasStyleRuleProps = true;
    }

    if (payload.fontSize && isFinite(payload.fontSize)) {
        styleRule += ` font-size: ${payload.fontSize}px${imp};`;
        hasStyleRuleProps = true;
    }
    if (payload.lineHeight && isFinite(payload.lineHeight)) {
        styleRule += ` line-height: ${payload.lineHeight}${imp};`;
        hasStyleRuleProps = true;
    }
    if (payload.letterSpacing != null && isFinite(payload.letterSpacing)) {
        styleRule += ` letter-spacing: ${payload.letterSpacing}em${imp};`;
        hasStyleRuleProps = true;
    }
    if (payload.fontOpticalSizing) {
        styleRule += ` font-optical-sizing: ${payload.fontOpticalSizing}${imp};`;
        hasStyleRuleProps = true;
    }
    const effectiveWdth = getEffectiveWidth(payload);
    if (effectiveWdth !== null) {
        styleRule += ` font-stretch: ${effectiveWdth}%${imp};`;
        hasStyleRuleProps = true;
    }
    const requestedStyle = getRequestedFontStyle(payload);
    if (requestedStyle !== null) {
        styleRule += ` font-style: ${requestedStyle}${imp};`;
        hasStyleRuleProps = true;
    }
    const allAxes = buildAllAxisSettings(payload);
    const boldAxes = buildBoldAxisSettings(payload, 700);
    if (allAxes.length > 0) {
        styleRule += ` font-variation-settings: ${allAxes.join(', ')}${imp};`;
        hasStyleRuleProps = true;
    }

    styleRule += ' }';
    if (hasStyleRuleProps) lines.push(styleRule);
    if (payload.fontColor) {
        lines.push(`${colorSelector} { color: ${payload.fontColor}${imp}; }`);
    }

    const effectiveWeight = getRequestedCssWeight(payload);
    if (effectiveWeight) {
        let weightProps = `font-weight: ${effectiveWeight}${imp}`;
        if (allAxes.length > 0) {
            weightProps += `; font-variation-settings: ${allAxes.join(', ')}${imp}`;
        }
        lines.push(`${weightSelector} { ${weightProps}; }`);
        let boldProps = `font-weight: 700${imp}`;
        if (boldAxes.length > 0) {
            boldProps += `; font-variation-settings: ${boldAxes.join(', ')}${imp}`;
        }
        lines.push(`${joinDropCapExcludedSelectors([
            buildBodySemanticSelector('strong', hostname),
            buildBodySemanticSelector('b', hostname)
        ])} { ${boldProps}; }`);
    }

    // Italic rule — ensure <em>/<i> render true italic with correct axis values
    if (payload.fontName) {
        const italicProps = buildItalicProps(payload, imp);
        lines.push(`${appendDropCapExclude(buildBodySemanticSelector(':where(em, i)', hostname))} { ${italicProps.join('; ')}; }`);
        // Bold-italic rule
        const boldItalicProps = buildItalicProps(payload, imp, 700);
        lines.push(`${appendDropCapExclude(buildBodySemanticSelector(':where(strong, b) :where(em, i)', hostname))} { ${boldItalicProps.join('; ')}; }`);
    }

    return lines.join('\n');
}

// ── Third Man In mode CSS ────────────────────────────────────────────────────

function generateThirdManInCSS(fontType, payload, aggressive) {
    if (!payload) return '';

    const imp = aggressive ? ' !important' : '';
    const lines = [];

    if (payload.fontFaceRule) {
        lines.push(payload.fontFaceRule);
    }

    const ft = fontType;

    const allAxes = buildAllAxisSettings(payload);
    const boldAxes = buildBoldAxisSettings(payload, 700);
    const effectiveWeight = getRequestedCssWeight(payload);

    // Comprehensive rule for non-bold marked elements
    const nonBoldProps = [];
    if (payload.fontName) nonBoldProps.push(`font-family: "${payload.fontName}"${imp}`);
    if (effectiveWeight) {
        nonBoldProps.push(`font-weight: ${effectiveWeight}${imp}`);
    }
    const effectiveWdth = getEffectiveWidth(payload);
    if (effectiveWdth !== null) {
        nonBoldProps.push(`font-stretch: ${effectiveWdth}%${imp}`);
    }
    const requestedStyle = getRequestedFontStyle(payload);
    if (requestedStyle !== null) nonBoldProps.push(`font-style: ${requestedStyle}${imp}`);
    if (allAxes.length > 0) {
        nonBoldProps.push(`font-variation-settings: ${allAxes.join(', ')}${imp}`);
    }
    if (nonBoldProps.length > 0) {
        lines.push(`${appendTmiTextExclude(`[data-affo-font-type="${ft}"]:not([data-affo-was-bold="true"])`)} { ${nonBoldProps.join('; ')}; }`);
    }

    // Bold rule
    if (payload.fontName || effectiveWeight) {
        const boldProps = [];
        if (payload.fontName) boldProps.push(`font-family: "${payload.fontName}"${imp}`);
        boldProps.push(`font-weight: 700${imp}`);
        if (boldAxes.length > 0) {
            boldProps.push(`font-variation-settings: ${boldAxes.join(', ')}${imp}`);
        }
        const boldSelector = joinTmiTextExcludedSelectors([
            `[data-affo-font-type="${ft}"][data-affo-was-bold="true"]`
        ]);
        lines.push(`${boldSelector} { ${boldProps.join('; ')}; }`);
    }

    lines.push(`${HEADING_SELECTOR}[data-affo-font-type="${ft}"], ${HEADING_SELECTOR} [data-affo-font-type="${ft}"], [data-affo-font-type="${ft}"] ${HEADING_SELECTOR}, [data-affo-font-type="${ft}"] ${HEADING_SELECTOR} * { font-family: revert${imp}; font-weight: revert${imp}; font-stretch: revert${imp}; font-style: revert${imp}; font-variation-settings: normal${imp}; }`);

    // Italic rule — ensure <em>/<i> render true italic with correct axis values
    if (payload.fontName) {
        const italicProps = buildItalicProps(payload, imp);
        const italicSelector = joinTmiTextExcludedSelectors([
            `:where(em, i)[data-affo-font-type="${ft}"]`,
            `[data-affo-font-type="${ft}"] :where(em, i)`
        ]);
        lines.push(`${italicSelector} { ${italicProps.join('; ')}; }`);
        // Bold-italic rule
        const boldItalicProps = buildItalicProps(payload, imp, 700);
        lines.push(`${appendTmiTextExclude(`[data-affo-font-type="${ft}"] :where(strong, b) :where(em, i)`)} { ${boldItalicProps.join('; ')}; }`);
    }

    // Other properties apply only to body text elements
    const otherProps = [];
    if (payload.fontOpticalSizing) otherProps.push(`font-optical-sizing: ${payload.fontOpticalSizing}${imp}`);
    if (payload.fontSize && isFinite(payload.fontSize)) {
        otherProps.push(`font-size: ${payload.fontSize}px${imp}`);
    }
    if (payload.lineHeight && isFinite(payload.lineHeight)) {
        otherProps.push(`line-height: ${payload.lineHeight}${imp}`);
    }
    if (payload.letterSpacing != null && isFinite(payload.letterSpacing)) {
        otherProps.push(`letter-spacing: ${payload.letterSpacing}em${imp}`);
    }

    if (otherProps.length > 0) {
        lines.push(`${buildThirdManInTextSelector(ft)} { ${otherProps.join('; ')}; }`);

        const hostname = (typeof window !== 'undefined' && window.currentTabHostname) || null;
        const siteSpecificRules = getSiteSpecificRules(fontType, otherProps, hostname);
        if (siteSpecificRules) {
            lines.push(siteSpecificRules);
        }
    }

    if (payload.fontColor) {
        lines.push(`${buildThirdManInColorSelector(ft)} { color: ${payload.fontColor}${imp}; }`);
    }

    const css = lines.join('\n');
    affoDebugLog(`🎯 Generated CSS for ${fontType}:`, css);
    return css;
}

// Element walker for Third Man In is now handled entirely by content.js
// (popup.js sends a 'runElementWalker' message instead of injecting a script)

// ── Node export (no-op in browser) ───────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        formatAxisValue,
        buildItalicProps,
        getArticleDeckExclude,
        getSiteSpecificRules,
        generateBodyCSS,
        generateBodyContactCSS,
        generateThirdManInCSS,
    };
}
