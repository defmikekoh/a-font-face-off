const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const configUtils = require('../src/config-utils.js');

Object.assign(global, configUtils);

const {
    generateBodyCSS,
    generateBodyContactCSS,
    generateThirdManInCSS,
} = require('../src/css-generators.js');

describe('independent CSS weight and axis override', () => {
    const generators = [
        generateBodyCSS,
        generateBodyContactCSS,
        (payload, aggressive) => generateThirdManInCSS('sans', payload, aggressive)
    ];

    for (const [index, generate] of generators.entries()) {
        it(`preserves face-selection weight, axis override, and bold in generator ${index}`, () => {
            const css = generate({ fontName: 'Test', fontWeight: 300, variableAxes: { wght: 470, wdth: 90 } }, true);
            assert.match(css, /font-weight:\s*300 !important/);
            assert.match(css, /font-variation-settings:\s*"wght" 470, "wdth" 90 !important/);
            assert.match(css, /font-weight:\s*700 !important/);
            assert.match(css, /font-variation-settings:\s*"wght" 700, "wdth" 90 !important/);
        });

        it(`returns to CSS weight after removing the axis in generator ${index}`, () => {
            const css = generate({ fontName: 'Test', fontWeight: 300, variableAxes: { wdth: 90 } }, false);
            assert.match(css, /font-weight:\s*300/);
            const normalRules = css.split('\n').filter(rule => !/font-weight:\s*700/.test(rule));
            assert.doesNotMatch(normalRules.join('\n'), /"wght"/);
        });
    }
});

describe('css-generators ignore comments selectors', () => {
    const payload = {
        fontName: 'Spectral',
        variableAxes: {},
    };

    it('does not exclude comments unless requested for body mode', () => {
        const css = generateBodyContactCSS(payload, false, false);
        assert.doesNotMatch(css, /\.comments-page/);
    });

    it('excludes comments-page when requested for body mode', () => {
        const css = generateBodyContactCSS(payload, false, true);
        assert.match(css, /:not\(\.comments-page\)/);
        assert.match(css, /:not\(\.comments-page \*\)/);
    });

    it('applies the same comment exclusions in face-off body css when requested', () => {
        const css = generateBodyCSS(payload, false, true);
        assert.match(css, /:not\(\.comments-page\)/);
        assert.match(css, /:not\(\.comments-page \*\)/);
    });

    it('excludes post headers from body-mode selectors', () => {
        const css = generateBodyContactCSS(payload, false, false);
        assert.match(css, /:not\(\.post-header\)/);
        assert.match(css, /:not\(\.post-header \*\)/);
    });

    it('excludes post headers from face-off body css', () => {
        const css = generateBodyCSS(payload, false, false);
        assert.match(css, /:not\(\.post-header\)/);
        assert.match(css, /:not\(\.post-header \*\)/);
    });

    it('excludes generic article deck selectors from body-contact css', () => {
        const css = generateBodyContactCSS(payload, false, false);
        assert.match(css, /:not\(:is\(:is\(article header :is\(p, div\)\):is\(/);
        assert.match(css, /#fullBleedHeaderContent header p/);
        assert.match(css, /\[id\*="summary" i\]/);
        assert.match(css, /\[class\*="standfirst" i\]/);
        assert.match(css, /\[data-testid\*="subheadline" i\]/);
        assert.match(css, /:not\(:is\(:is\(article header :is\(p, div\)\):is\([^)]*\), #fullBleedHeaderContent header p\) \*\)/);
    });

    it('excludes generic article deck selectors from face-off body css', () => {
        const css = generateBodyCSS(payload, false, false);
        assert.match(css, /:not\(:is\(:is\(article header :is\(p, div\)\):is\(/);
        assert.match(css, /#fullBleedHeaderContent header p/);
        assert.match(css, /\[name\*="excerpt" i\]/);
        assert.match(css, /\[itemprop\*="deck" i\]/);
    });

    it('does not exclude all article-header paragraphs wholesale', () => {
        const css = generateBodyContactCSS(payload, false, false);
        assert.doesNotMatch(css, /:not\(article header p\):not\(article header p \*\)/);
        assert.doesNotMatch(css, /:not\(article header div\):not\(article header div \*\)/);
    });
});

describe('css-generators application chrome and ChatGPT scoping', () => {
    const payload = {
        fontName: 'Spectral',
        fontWeight: 420,
        variableAxes: { wght: 420 },
    };

    it('excludes navigation, form, and code subtrees from body-contact CSS', () => {
        const css = generateBodyContactCSS(payload, false, false);
        assert.match(css, /:not\(nav \*\)/);
        assert.match(css, /:not\(form \*\)/);
        assert.match(css, /:not\(code \*\)/);
        assert.match(css, /:not\(\[role="navigation"\] \*\)/);
    });

    it('scopes body-contact CSS to semantic ChatGPT main content', () => {
        const css = generateBodyContactCSS(payload, false, false, 'chatgpt.com');
        assert.match(css, /body :is\(main, \[role="main"\]\)/);
        assert.doesNotMatch(css, /^body, body /);
        assert.doesNotMatch(css, /data-message-author-role|data-chatgpt-selection|data-markdown-text-style/);
        assert.ok(css.includes('[contenteditable]:not([contenteditable="false"])'));
        assert.ok(css.includes('[role="textbox"]'));
        assert.ok(css.includes('[role="toolbar"]'));
        assert.ok(css.startsWith('body :is(main, [role="main"]) *'), 'Do not apply to main itself and inherit into excluded UI');
        assert.match(css, /body :is\(main, \[role="main"\]\).* strong/);
    });

    it('applies the same ChatGPT scope to face-off body CSS and subdomains', () => {
        const css = generateBodyCSS(payload, false, false, 'team.chatgpt.com');
        assert.match(css, /body :is\(main, \[role="main"\]\)/);
        assert.doesNotMatch(css, /^body, body /);
    });
});

describe('css-generators bold variable-axis overrides', () => {
    const payload = {
        fontName: 'Roboto Slab',
        variableAxes: {
            wght: 385,
            CASL: 1,
        },
    };

    it('does not carry wght into body bold overrides', () => {
        const css = generateBodyCSS(payload, false, false);
        const boldRule = css.split('\n').find(line => line.startsWith('body strong'));
        assert.ok(boldRule);
        assert.match(css, /font-weight: 700/);
        assert.match(boldRule, /"wght" 700[^}]*"CASL" 1/);
        assert.doesNotMatch(boldRule, /"wght" 385/);
    });

    it('does not carry wght into body-contact bold overrides', () => {
        const css = generateBodyContactCSS(payload, false, false);
        const boldRule = css.split('\n').find(line => line.startsWith('body strong'));
        assert.ok(boldRule);
        assert.match(css, /font-weight: 700/);
        assert.match(boldRule, /"wght" 700[^}]*"CASL" 1/);
        assert.doesNotMatch(boldRule, /"wght" 385/);
    });

    it('does not carry wght into third-man-in bold overrides', () => {
        const css = generateThirdManInCSS('serif', payload, false);
        const boldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="serif"][data-affo-was-bold="true"]'));
        assert.match(css, /font-weight: 700/);
        assert.match(boldRule, /"wght" 700/);
        assert.match(boldRule, /"CASL" 1/);
        assert.ok(boldRule);
        assert.doesNotMatch(boldRule, /"wght" 385/);
    });

    it('keeps walker-marked bold descendants out of the non-bold TMI rule', () => {
        const css = generateThirdManInCSS('serif', payload, false);
        const nonBoldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="serif"]:not([data-affo-was-bold="true"])'));
        const boldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="serif"][data-affo-was-bold="true"]'));
        assert.ok(nonBoldRule);
        assert.ok(boldRule);
        assert.match(nonBoldRule, /:not\(\[data-affo-was-bold="true"\]\)/);
        assert.match(boldRule, /\[data-affo-font-type="serif"\]\[data-affo-was-bold="true"\]/);
    });

    it('does not treat unmarked third-man-in strong descendants as bold', () => {
        const css = generateThirdManInCSS('sans', {
            fontName: 'Merriweather',
            fontSize: 15.5,
            variableAxes: {}
        }, false);
        const nonBoldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="sans"]:not([data-affo-was-bold="true"])'));
        const boldRule = css.split('\n').find(line => line.includes('font-weight: 700'));

        assert.ok(nonBoldRule);
        assert.ok(boldRule);
        assert.doesNotMatch(boldRule, /strong\[data-affo-font-type="sans"\]/);
        assert.doesNotMatch(boldRule, /\[data-affo-font-type="sans"\] strong/);
        assert.match(boldRule, /^\[data-affo-font-type="sans"\]\[data-affo-was-bold="true"\]/);
    });

    it('resets headings inside third-man-in marked containers', () => {
        const css = generateThirdManInCSS('serif', payload, false);
        const headingRule = css.split('\n').find(line => line.includes('[data-affo-font-type="serif"] :is(h1, h2, h3, h4, h5, h6)'));
        assert.ok(headingRule);
        assert.match(headingRule, /font-family: revert/);
        assert.match(headingRule, /font-weight: revert/);
        assert.match(headingRule, /font-variation-settings: normal/);
    });

    it('keeps article decks out of third-man-in replacement selectors', () => {
        const css = generateThirdManInCSS('serif', payload, false);
        const nonBoldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="serif"]:not([data-affo-was-bold="true"])'));
        const boldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="serif"][data-affo-was-bold="true"]'));
        assert.ok(nonBoldRule);
        assert.ok(boldRule);
        assert.match(nonBoldRule, /:not\(:is\(:is\(article header :is\(p, div\)\):is\(/);
        assert.match(nonBoldRule, /#fullBleedHeaderContent header p/);
        assert.match(boldRule, /:not\(:is\(:is\(article header :is\(p, div\)\):is\(/);
        assert.match(boldRule, /#fullBleedHeaderContent header p/);
    });
});

describe('css-generators static italic style', () => {
    it('emits font-style without adding ital to font-variation-settings', () => {
        const css = generateBodyCSS({
            fontName: 'IBM Plex Serif',
            fontStyle: 'italic',
            variableAxes: {},
        }, false, false);
        assert.match(css, /font-style:italic/);
        assert.doesNotMatch(css, /"ital" 1/);
    });

    it('keeps slnt as a variable axis setting', () => {
        const css = generateThirdManInCSS('serif', {
            fontName: 'Roboto Flex',
            variableAxes: { slnt: -10 },
        }, false);
        assert.match(css, /font-style: oblique 10deg/);
        assert.match(css, /font-variation-settings: "slnt" -10/);
    });

    for (const generate of [generateBodyCSS, generateBodyContactCSS, payload => generateThirdManInCSS('sans', payload, false)]) {
        it('retains upright-axis overrides and removes zero slant for emphasis without guessing an angle', () => {
            const css = generate({ fontName: 'Test', fontStyle: 'italic', variableAxes: { ital: 0, slnt: 0, wght: 470 } }, false);
            assert.match(css, /"ital" 0, "slnt" 0, "wght" 470/);
            const emphasis = css.split('\n').filter(rule => /font-style: italic/.test(rule) && /"ital" 1/.test(rule));
            assert.ok(emphasis.length > 0);
            assert.doesNotMatch(emphasis.join('\n'), /"slnt"/);
            assert.match(emphasis.join('\n'), /"wght" 700/);
        });

        it('clears inherited zero slant when it is the only axis on emphasis', () => {
            const css = generate({ fontName: 'Test', variableAxes: { slnt: 0 } }, false);
            assert.match(css, /font-style: italic; font-variation-settings: normal/);
            assert.doesNotMatch(css, /"slnt" -10/);
        });
    }
});

describe('css-generators third-man-in text sizing', () => {
    it('applies body text sizing to marked links/italics and nested links/italics inside marked text containers, excluding footnote anchors', () => {
        const css = generateThirdManInCSS('serif', {
            fontName: 'Spectral',
            fontSize: 19,
            lineHeight: 1.7,
            letterSpacing: 0.02,
            variableAxes: {}
        }, false);
        const textRule = css.split('\n').find(line => line.includes('font-size: 19px'));
        assert.ok(textRule);
        assert.match(textRule, /html body div\[data-affo-font-type="serif"\]/);
        assert.match(textRule, /html body blockquote\[data-affo-font-type="serif"\]/);
        assert.match(textRule, /html body a\[data-affo-font-type="serif"\]:not\(\.footnote-anchor\)/);
        assert.match(textRule, /html body em\[data-affo-font-type="serif"\]/);
        assert.match(textRule, /html body i\[data-affo-font-type="serif"\]/);
        assert.match(textRule, /html body p\[data-affo-font-type="serif"\] a:not\(\.footnote-anchor\)/);
        assert.match(textRule, /html body div\[data-affo-font-type="serif"\] a:not\(\.footnote-anchor\)/);
        assert.match(textRule, /html body blockquote\[data-affo-font-type="serif"\] a:not\(\.footnote-anchor\)/);
        assert.match(textRule, /html body p\[data-affo-font-type="serif"\] :where\(em, i\)/);
        assert.match(textRule, /html body div\[data-affo-font-type="serif"\] :where\(em, i\)/);
        assert.match(textRule, /html body blockquote\[data-affo-font-type="serif"\] :where\(em, i\)/);
        assert.match(textRule, /font-size: 19px/);
        assert.match(textRule, /line-height: 1\.7/);
        assert.match(textRule, /letter-spacing: 0\.02em/);
        assert.match(textRule, /:not\(:is\(:is\(article header :is\(p, div\)\):is\(/);
        assert.match(textRule, /#fullBleedHeaderContent header p/);
    });

    it('does not emit cascading font-size rules for percent scaling', () => {
        const css = generateThirdManInCSS('serif', {
            fontName: 'Spectral',
            fontSizeScale: 112,
            lineHeight: 1.7,
            variableAxes: {}
        }, false);
        assert.doesNotMatch(css, /font-size:/);
        assert.match(css, /line-height: 1\.7/);
    });
});

describe('css-generators link color preservation', () => {
    it('keeps body color rules from explicitly matching anchors', () => {
        const css = generateBodyContactCSS({
            fontName: 'Spectral',
            fontColor: '#333333',
            variableAxes: {}
        }, false, false);
        const colorRule = css.split('\n').find(line => line.includes('color: #333333'));

        assert.ok(colorRule);
        assert.match(colorRule, /:not\(a\):not\(a \*\)/);
        assert.match(colorRule, /:not\(:has\(a\)\)/);
    });

    it('keeps face-off body color rules from explicitly matching anchors', () => {
        const css = generateBodyCSS({
            fontName: 'Spectral',
            fontColor: '#333333',
            variableAxes: {}
        }, false, false);
        const colorRule = css.split('\n').find(line => line.includes('color:#333333'));

        assert.ok(colorRule);
        assert.match(colorRule, /:not\(a\):not\(a \*\)/);
        assert.match(colorRule, /:not\(:has\(a\)\)/);
    });

    it('keeps third-man-in sizing on links but applies color only through non-anchor selectors', () => {
        const css = generateThirdManInCSS('serif', {
            fontName: 'Spectral',
            fontSize: 19,
            fontColor: '#333333',
            variableAxes: {}
        }, false);
        const textRule = css.split('\n').find(line => line.includes('font-size: 19px'));
        const colorRule = css.split('\n').find(line => line.includes('color: #333333'));

        assert.ok(textRule);
        assert.ok(colorRule);
        assert.match(textRule, /html body p\[data-affo-font-type="serif"\] a:not\(\.footnote-anchor\)/);
        assert.match(colorRule, /:not\(a\):not\(a \*\)/);
        assert.match(colorRule, /:not\(:has\(a\)\)/);
        assert.doesNotMatch(colorRule, /a\[data-affo-font-type="serif"\]/);
        assert.doesNotMatch(colorRule, / a:not\(\.footnote-anchor\)/);
    });
});

describe('css-generators third-man-in heading preservation', () => {
    it('keeps marked heading descendants out of TMI replacement rules', () => {
        const css = generateThirdManInCSS('sans', {
            fontName: 'Inter',
            fontSize: 20,
            fontWeight: 420,
            variableAxes: { wght: 420 }
        }, false);
        const nonBoldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="sans"]:not([data-affo-was-bold="true"])'));
        const boldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="sans"][data-affo-was-bold="true"]'));
        const textRule = css.split('\n').find(line => line.includes('font-size: 20px'));

        assert.ok(nonBoldRule);
        assert.ok(boldRule);
        assert.ok(textRule);
        assert.match(nonBoldRule, /:not\(:is\(h1, h2, h3, h4, h5, h6\)\)/);
        assert.match(nonBoldRule, /:not\(:is\(h1, h2, h3, h4, h5, h6\) \*\)/);
        assert.match(boldRule, /\[data-affo-font-type="sans"\]\[data-affo-was-bold="true"\]:not\(:is\(h1, h2, h3, h4, h5, h6\)\):not\(:is\(h1, h2, h3, h4, h5, h6\) \*\)/);
        assert.match(textRule, /html body p\[data-affo-font-type="sans"\]:not\(:is\(h1, h2, h3, h4, h5, h6\)\):not\(:is\(h1, h2, h3, h4, h5, h6\) \*\)/);
    });

    it('resets both marked headings and marked descendants inside headings', () => {
        const css = generateThirdManInCSS('serif', {
            fontName: 'Spectral',
            variableAxes: {}
        }, false);
        const resetRule = css.split('\n').find(line => line.includes('font-family: revert'));

        assert.ok(resetRule);
        assert.match(resetRule, /:is\(h1, h2, h3, h4, h5, h6\)\[data-affo-font-type="serif"\]/);
        assert.match(resetRule, /:is\(h1, h2, h3, h4, h5, h6\) \[data-affo-font-type="serif"\]/);
        assert.match(resetRule, /\[data-affo-font-type="serif"\] :is\(h1, h2, h3, h4, h5, h6\) \*/);
    });
});

describe('css-generators drop cap preservation', () => {
    const payload = {
        fontName: 'Spectral',
        fontSize: 19,
        lineHeight: 1.65,
        fontWeight: 420,
        variableAxes: {}
    };

    function assertDropCapExclusion(css) {
        const layoutContainerException = ':not(:is([data-drop-cap], [data-dropcap]):has(> :is(p, li, blockquote) ~ :is(p, li, blockquote)))';

        assert.ok(css.includes(':not(:is(p, li, blockquote))'));
        assert.ok(css.includes(layoutContainerException));
        assert.ok(css.includes(`${layoutContainerException} *)`));
        assert.match(css, /\[style\*="initial-letter" i\]/);
        assert.match(css, /\[class~="dropcap" i\]/);
        assert.doesNotMatch(css, /\[class\*="dropcap" i\]/);
        assert.match(css, /\[data-drop-cap\]/);
        assert.doesNotMatch(css, /:not\(:is\(\[style\*="var\(--drop-cap" i\][^)]*\)\):not\(:is\(p, li, blockquote\)\)/);
    }

    it('keeps drop-cap elements out of body-contact replacement selectors', () => {
        assertDropCapExclusion(generateBodyContactCSS(payload, false, false));
    });

    it('keeps drop-cap elements out of body-mode replacement selectors', () => {
        assertDropCapExclusion(generateBodyCSS(payload, false, false));
    });

    it('keeps drop-cap elements out of third-man-in replacement selectors', () => {
        assertDropCapExclusion(generateThirdManInCSS('serif', payload, false));
    });

    it('allows semantic prose hosts while protecting dedicated drop-cap descendants', () => {
        const css = generateThirdManInCSS('serif', payload, false);
        const nonBoldRule = css.split('\n').find(line => line.startsWith('[data-affo-font-type="serif"]:not([data-affo-was-bold="true"])'));

        assert.ok(nonBoldRule);
        assert.ok(nonBoldRule.includes(':not(:is(p, li, blockquote))'));
        assert.ok(nonBoldRule.includes(':not(:is([data-drop-cap], [data-dropcap]):has(> :is(p, li, blockquote) ~ :is(p, li, blockquote)))'));
    });
});

describe('css-generators percent font-size scaling', () => {
    it('leaves body contact font-size scaling to content-side computed px application', () => {
        const css = generateBodyContactCSS({
            fontSizeScale: 112,
            variableAxes: {}
        }, false, false);
        assert.equal(css, '');
    });
});

it('emits optical sizing independently of explicit opsz and omits unset values', () => {
    for (const generate of [generateBodyCSS, generateBodyContactCSS, generateThirdManInCSS.bind(null, 'sans')]) {
        const config = { fontName: 'Example', variableAxes: { opsz: 28 } };
        assert.doesNotMatch(generate(config, true), /font-optical-sizing/);
        for (const value of ['none', 'auto']) {
            const css = generate({ ...config, fontOpticalSizing: value }, true);
            assert.match(css, new RegExp('font-optical-sizing:\\s*' + value + ' !important'));
            assert.match(css, /"opsz" 28/);
        }
    }
});
