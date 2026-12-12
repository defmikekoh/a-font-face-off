# CSS Generation (css-generators.js)

Shared CSS generation functions used by popup.js and content.js (each has its own copy since they run in different contexts).

## Constants

- **`GUARD_EXCLUDE`** — `:not([data-affo-guard]):not([data-affo-guard] *)`. Appended to all broad CSS selectors (Body mode `sel`/`weightSel`, Body Contact `selector`/`weightSelector`) to prevent the extension's own injected CSS from matching guarded overlays (e.g. quick pick panel).
- **`UI_SUBTREE_EXCLUDE`** — Excludes navigation, footer, aside, form, and ARIA landmark roots plus descendants from broad Body/Body Contact selectors.
- **`BODY_CODE_EXCLUDE`** — Excludes `pre`/`code`/`kbd`/`samp`/`tt` roots and descendants so Body Contact does not flatten code typography.
- **`CHATGPT_MESSAGE_SELECTOR`** — `body [data-message-author-role]`. On ChatGPT hosts, Body and Body Contact rules are generated against this stable conversation scope instead of `body`, keeping sidebar history, application controls, and `#prompt-textarea` outside style invalidation.
- **`DROP_CAP_EXCLUDE`** — Protects elements with semantic drop-cap hints in `style` (`var(--drop-cap)` or `initial-letter`), exact `class` tokens, `data-drop-cap`, `data-dropcap`, and `data-testid`, plus their descendants. Semantic prose hosts (`p`, `li`, and `blockquote`) are deliberately not protected: sites such as The New Yorker put a `dropcap` class on the whole paragraph and style only its `::first-letter`, so AFFO can replace the paragraph font while the explicitly styled initial remains intact. Dedicated glyph elements such as Guardian drop-cap spans remain excluded. A `data-drop-cap`/`data-dropcap` node with two or more direct prose siblings is treated as a structural story container rather than a protected glyph wrapper; single-paragraph and dedicated-glyph wrappers remain protected. Exact class-token matching avoids treating generated container classes such as `dropCap-hash` as drop-cap elements.

## Registered vs Custom Axes

Registered OpenType axes map to high-level CSS properties AND are also included in `font-variation-settings` (via `buildAllAxisSettings`). This dual strategy keeps high-level properties for cascade/inheritance while bypassing `@font-face` descriptor clamping — e.g. Google Fonts serving `font-weight: 400` single-value `@font-face` descriptors that silently clamp `font-weight: 470` to 400. Per CSS Fonts L4 §7.2, `font-variation-settings` (Step 12) overrides `font-weight` (Step 2), ensuring the raw axis value is used.

| Axis | High-level CSS Property | Also in `font-variation-settings`? |
|------|-------------|----|
| `wght` | `font-weight: 380` | `"wght" 380` |
| `wdth` | `font-stretch: 90%` | `"wdth" 90` |
| `slnt` | `font-style: oblique 12deg` | `"slnt" -12` |
| static italic | `font-style: italic` from `fontStyle: "italic"` | — |
| true variable `ital` | `font-style: italic` | `"ital" 1` |
| `opsz` | `font-optical-sizing: auto` | `"opsz" 14` |
| `GRAD`, `CASL`, etc. | — | `"GRAD" 150` |

**Detection note:** Browsers don't expose registered axes in `font-variation-settings` — they're resolved into the high-level CSS properties above. WhatFont's `detectVariableAxes()` reads both `font-variation-settings` (for custom axes) and the high-level CSS properties (for registered axes), mapping non-default values back to axis tags (e.g., `font-stretch: 75%` → `wdth: 75`).

## Helper Functions

- **`getRequestedCssWeight(config)`** — Returns the numeric CSS face-selection weight or `null`. Checks `config.fontWeight` first, otherwise uses `config.variableAxes.wght`. An explicit `wght` is emitted independently in `font-variation-settings` and controls rendered weight for fonts supporting the axis.
- **`getExplicitAxisWeight(config)`** — Reads only `config.variableAxes.wght`; used to explain the override in the popup.
- **`getEffectiveWidth(config)`** — Same pattern for wdth. Checks `config.wdthVal` then `config.variableAxes.wdth`. (Legacy `wdthVal` only exists in old stored domain data; new payloads use `variableAxes` exclusively.)
- **`getEffectiveSlant(config)`** — Same pattern for slnt. (Legacy `slntVal` — same note as wdth.)
- **`getEffectiveItalic(config)`** — Returns `1` for static `fontStyle: "italic"`, otherwise reads `variableAxes.ital`.
- **`getRequestedFontStyle(config)`** — Requests an italic face when basic Italic or `ital >= 1` is active; otherwise requests oblique with the negated OpenType slant angle (including zero). Explicit axes are emitted independently.
- **`buildAllAxisSettings(config)`** — Returns array of `'"axis" value'` strings for ALL axes (registered + custom) from `config.variableAxes`. Used by all CSS generators so that `font-variation-settings` bypasses `@font-face` descriptor clamping.
- **`buildCustomAxisSettings(config)`** — Backward-compatible: returns array of `'"axis" value'` strings for custom axes only. Filters out all registered axes (`wght`, `wdth`, `slnt`, `ital`, `opsz`) from `config.variableAxes`.
- **`buildItalicProps(payload, imp, weightOverride?)`** — Returns italic/bold-italic properties. Requests `font-style: italic`, forces an existing `ital` axis to `1`, removes explicit zero slant so the browser selects a supported italic/oblique face or axis value, and overrides an existing `wght` axis for bold-italic. Emits `font-variation-settings: normal` if removing zero slant leaves no axes, preventing inheritance of the upright override.
- **`buildThirdManInTextSelector(fontType)`** — Returns selectors for body-text sizing/spacing in TMI mode, including marked links/italics (`a`/`em`/`i` with `data-affo-font-type`) and matching descendants inside marked `p`/`span`/`td`/`th`/`li` containers so article anchors and emphasized text inherit the same `font-size`, `line-height`, and `letter-spacing` as surrounding body text. Substack-style `.footnote-anchor` links plus `sup`/`sub` are intentionally excluded so site-specific superscript sizing, `line-height: 0`, and vertical offset rules can keep them from expanding line boxes.
- TMI replacement selectors exclude heading subtrees (`h1`-`h6` and descendants), so inline emphasis inside headings, such as `h2 > strong`, keeps the site's original heading family instead of receiving the TMI bold replacement.
- TMI text selectors append the drop-cap exclusion to each selector term, and the content walker also skips matching drop-cap elements so direct marker-based font replacement does not flatten decorative initials.
- `fontSizeScale` intentionally does not emit CSS `font-size:%` rules; content.js computes scaled px sizes per matched element to avoid nested percentage compounding.
- Body/Body Contact generators accept an optional hostname. `chatgpt.com` and its subdomains use message-root selectors for normal, weight, color, bold, italic, and bold-italic rules; popup.js passes the active origin explicitly.
- **`ARTICLE_DECK_SELECTOR`** — Built once per script by `buildArticleDeckSelector()`. Keep `:is(article header :is(p, div))` ahead of the separate `:is(...)` containing the 35 attribute tests. This lets Firefox reject elements outside article headers early while preserving specificity. The tests look for `summary`, `subtitle`, `dek`, `deck`, `standfirst`, `subheadline`, or `excerpt` in `id`, `class`, `data-testid`, `itemprop`, or `name`. The independent `#fullBleedHeaderContent header p` branch also protects paragraphs without these hints.
- **`getArticleDeckExclude()`** — Returns `:not(...)` exclusions for the article-deck selector and its descendants. Appended to the broad Body/Body Contact selectors so AFFO leaves likely standfirst/deck text alone without excluding every `article header` paragraph wholesale.

## Italic & Bold-Italic Override Strategy

All three CSS generators produce explicit rules for italic elements (`<em>`, `<i>`) and bold-italic combinations (`<strong>/<b>` containing `<em>/<i>`). This requests italic emphasis and lets the browser match the font's supported styles and ranges:

- **Italic rule**: `:where(em, i)` gets `font-style: italic` plus active axis settings (`ital` forced to `1`, explicit zero `slnt` removed; nonzero slant retained)
- **Bold-italic rule**: `:where(strong, b) :where(em, i)` gets italic props plus `font-weight: 700` with `wght` axis override
- Built via `buildItalicProps(payload, imp, weightOverride?)` in `css-generators.js`
- TMI mode uses `[data-affo-font-type]` attribute selectors; body/body-contact use `body :where(...)` descendant selectors
- TMI bold CSS also excludes `[data-affo-was-bold="true"]` nodes from the non-bold rule and routes them through the bold override, so walker-marked links/spans nested inside bold wrappers keep `700` instead of being flattened to the configured text weight
