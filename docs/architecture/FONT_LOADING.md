# Font Loading Architecture

## Async Architecture

Async operations are Promise-based. The popup's content-script bridges use `executeScript` polling for font preparation, viewport restoration, and element-walker completion. Preparation and restoration check immediately, then wait 16, 32, 64 and at most 100 ms between subsequent checks. Each check can advance queued inline work on a hidden tab.

## Apply Button Latency

The popup keeps `Loading...` visible through font preparation, storage/CSS changes, viewport restoration, and button-state refresh. An uncached remote font can require CSS and binary downloads plus decoding; readiness includes the configured face and supplemental bold face. Popup preparation has a 45-second bridge deadline, with individual background fetches capped at 15 seconds and the subsequent document face-readiness check capped at 20 seconds. This differs from the five-second fail-open policy for persisted page application described below. TMI also awaits element marking, so large documents can add work.

TMI Apply reuses the page's completed classification when switching fonts. A required scan can also progress through the popup's polling bridge, which advances one pending chunk per poll without waiting on source-tab timers. Previously every Apply invalidated classification and started another timer-driven scan; on Firefox Android a hidden source tab could suspend those timers, leaving Apply waiting until the walker polling limit even when both fonts were already loaded.

Viewport restoration waits for three layout frames on visible pages. On hidden pages, including Android's source tab while the popup tab is open, it restores immediately using the anchor's layout rect. If a visible page becomes hidden during the frame sequence, it cancels the pending frame and finishes restoration. This avoids waiting for suspended animation frames until the popup's five-second restoration deadline, and prevents a stale scroll correction when the source tab becomes visible again. Pages at the very top have no captured anchor and already skip this step.

## Font Loading Optimizations (Page Reload)

A 4-stage pipeline ensures fonts load as early as possible:

1. **Early background warming from `left-toolbar.js`** (`document_start`): Reads `affoApplyMap` from storage and sends `affoWarmFontFace` for saved remote families in the resolved scope. These include named Line Change targets, `body` for Body Contact and the present `serif`/`sans`/`mono` positions for TMI. The toolbar skips Wait For It domains, local fonts, parameter-only rules and unresolved Sroulette pools. It warms each family, requested weight and italic combination once per document, before checking which original families appear on the page. The stored domain shape selects the mode in normal data; mixed legacy/synced entries use `affoCurrentView`, then legacy `affoCurrentMode`, and conservatively warm all present positions only when neither identifies an applied mode. The background resolves/fetches Google CSS and warms the configured current-weight Latin WOFF2 in IndexedDB. The warming step adds no page-level stylesheet. The main content runtime normally starts once head/body exist, so font loading and CSS application can begin while the page is still parsing. Apply After Parsing domains defer that runtime until parsing finishes.
2. **Family lookup**. The content script requests the selected family's rules from the background when loading a remote family. If the catalog has no matching entry, Google Fonts resolution proceeds.
3. **Explicit face readiness in `content.js`**: Google CSS and selected font binaries are fetched through the background, then registered as `FontFace` objects on every domain. This avoids both load-bearing page `<link>` elements and site CSP restrictions on page-level font URLs. The reapply path then calls `document.fonts.load()` for the configured face plus the supplemental bold face. Custom paths use either their existing CSS rules or the same binary `FontFace` mechanism before the readiness check. It does not wait on `document.fonts.ready`, which could be delayed by unrelated site fonts.
4. **Bounded stable visible swap**: AFFO keeps the page's current font styling while the configured face becomes ready, captures a readable element near the top of the viewport, applies the complete CSS change once, and restores that element's viewport offset over the next layout frames. Readiness is capped at five seconds for persisted page application; on error or timeout AFFO applies the configured family CSS and lets the browser use its fallback until the face becomes available. TMI CSS does not wait for the element walker to finish; it begins matching as markers are added. Popup-triggered applies use the same content-script preparation/anchor bridge before injecting user-origin CSS.

Result: fetching still starts at `document_start`, but font work cannot keep the page load pending indefinitely or suppress a saved configuration. The normal path retains the stable swap, while the bounded fail-open path prefers usable page styling over an unbounded wait.

## css2Url Resolution

Google Fonts CSS2 API URLs are derived at runtime from `fontName` + Google Fonts metadata. They are not stored in domain storage or a local storage URL cache:

- **font-url-utils.js**: Shared pure URL builder used by popup.js and the background font runtime
- **popup.js**: Computes css2 URLs directly for popup previews and immediate tab injection, but does not include them in `buildPayload()`
- **background.js**: Routes `resolveCss2Url` runtime messages from popup/content/toolbar to `background-font-runtime.js`
- **background-font-runtime.js**: Loads `gfMetadataCache` or bundled `data/gf-axis-registry.json`, memoizes resolved URLs in memory only, and owns CORS-safe font fetch/WOFF2 cache handling
- **content.js**: Requests css2 URLs from background.js when loading Google Fonts
- **popup.js / content.js / left-toolbar.js**: Request css2 URLs from background.js; each keeps only short-lived in-memory promise/memo maps for duplicate calls in the same context
- **Domain storage (affoApplyMap)**: Does NOT store css2Url

## One-shot Page Fonts in Face-off

A pinned WhatFont card exposes a `Face-off` action for comparing the detected page font without adding it to custom fonts:

1. `left-toolbar.js` installs a bounded document-start observer for string-backed page-realm `FontFace` constructor calls. `whatfont_core.js` collects matching captured calls, same-origin-accessible `@font-face` rules, and candidate stylesheet URLs. Captured metadata stays in the content-script realm and is sent to the background only when the user invokes Face-off; binary constructor sources are not copied.
2. `background.js` uses `page-font-utils.js` to extract matching rules, resolve relative font URLs, select the rule matching the detected weight/style, derive variable-axis ranges proven by the selected `@font-face` descriptors, and fetch candidate stylesheets when page CSSOM access is blocked.
3. Background fetches the selected WOFF2, WOFF, TTF, or OTF binary through `background-font-runtime.js`, detects its container from the binary signature, and replaces its remote source with a correctly typed temporary data URL. This avoids cross-origin font restrictions when the rule moves from the source page to the extension popup.
4. Background writes a short-lived `affoFaceoffPageFontDraft` and opens the popup.
5. `popup.js` removes the draft immediately, registers its `fontFaceRule` and proven axis definition in memory, converts the embedded source to a popup-safe blob URL, forces Face-off mode, and loads it into the top preview.

Adobe Fonts specimen pages are a special dynamic-source case: their internal families (for example `jyts-n5`) are loaded through `use.typekit.net/pf/tk/...` XHR resources and may have no stylesheet `@font-face` rule. WhatFont collects only a resource whose Adobe family/style path exactly matches the detected internal family. The background then synthesizes a temporary `@font-face` rule and passes its response through the same font-signature validation and data-URL embedding pipeline as stylesheet-discovered fonts.

The temporary family is preview-only. It is not added to custom CSS, favorites, domain storage, or saved Face-off UI state. Face-off Apply and Save Favorite are disabled until the top panel switches to a normal font. No CSS or font source is injected into the source page.

## WOFF2 Binary Cache

Google fonts no longer rely on page-level Google Fonts `<link>` injection. On every domain, `content.js` asks `background-font-runtime.js` to fetch the Google Fonts CSS, select matching WOFF2 subsets, and fetch font binaries via `affoFetch`.

Binary font responses are cached in IndexedDB (`affo-font-cache` / `fonts`) as `ArrayBuffer` records keyed by URL. This avoids the old `browser.storage.local.affoFontCache` format, which stored large `Array.from(Uint8Array)` payloads and created avoidable serialization/deserialization pressure on Android Firefox. Cache management still uses a 1-year TTL and an 80MB size cap; the Options page queries/clears the cache through background runtime messages.

The background shares in-flight requests by URL and response type across inspection, warming and page loads and keeps a short in-memory cache for text responses such as Google Fonts CSS. Pending IndexedDB writes are readable immediately, so the document-start warm and content-script load share one WOFF2 request even when they overlap. Each inspection can disconnect independently. The last consumer leaving aborts the fetch. Background consumers treat binary buffers as immutable and reuse them through the write queue. IndexedDB and extension messaging handle their own copies.

Before requesting Google WOFF2 files, `content.js` samples visible text nodes from the current document, converts them to Unicode code points, and selects only `@font-face` entries whose `unicode-range` overlaps the page text. Loads started within two seconds share that snapshot, while lazy-subset checks force a fresh scan. The visibility scan caches ancestor results, and parsed Google Fonts CSS is memoized, avoiding repeated DOM/computed-style and CSS parsing work across TMI families. The configured weight is ordered before the supplemental bold face inside each subset group. The initial FontFace pass is capped by a byte budget, so a complex variable family can render with the first needed subset while selected secondary subsets are deferred to idle time and loaded serially. Subsets whose scripts are not present in the initial visible text stay unloaded; a short-lived mutation observer only queues them later if newly added text overlaps those unicode ranges.

The shared selector in `font-face-utils.js` ignores U+200C and U+200D as subset triggers. This keeps emoji sequences from requesting an unrelated script while surrounding letters still select their own subsets. Warming and initial load priority use ASCII letter coverage, so shared currency signs and punctuation cannot promote a subset to primary Latin. If no range matches, the initial pass selects one primary Latin file at the preferred weight or one eligible file for a family without Latin coverage. Files without range information retain their separate weights. Lazy checks only request actual matches.

Expired-cache maintenance is deferred five seconds after a background wake, runs at most once per 24 hours (tracked by `affoFontCacheLastMaintenance`), and uses the IndexedDB `timestamp` index to visit only expired rows. Cache statistics use the running byte count, indexed record count and endpoint timestamps.

Custom font `@font-face` blocks support WOFF2, WOFF, TrueType (TTF), and OpenType (OTF) sources over HTTP(S) or base64 `data:` URLs. Source parsing follows the effective final `src` descriptor, skips obsolete EOT/SVG sources, recognizes both `format()` hints and URL/data-MIME formats, and tries the remaining supported sources in declaration order when decoding or fetching one fails. They use the same initial byte-budget and idle serial-defer model on every site, preventing multi-variant custom families from decoding every selected variant in parallel during first apply.

Variable-axis metadata is read from WOFF2, WOFF, TTF, and OTF binaries when an `fvar` table is present.

## Page font lifetime

Body Contact and TMI share a readiness promise for the same family,
style and weight descriptors. Each panel keeps its own viewport anchor.
If another face of that family is loading, the requesting panel rechecks the
available weights when the load finishes. A failed readiness promise is evicted.

For Google Fonts, a registered variable face can satisfy another weight when
all subsets of the requested style have the same range, the range covers the
requested weight and 700, and the initial files registered successfully. The
lookup reuses the original readiness promise. CSS still applies the requested
weight. Mixed ranges, separate static cuts and out-of-range weights use the
ordinary selection path. A subset failure or observation timeout clears range
reuse so a new weight can trigger a fresh check.

Line Change reuses the last matching load per family when editing size, color,
spacing or line height. These edits still update page styles. A changed face
requested during a load runs afterward if the rule is still active. Scope
changes and forced refreshes bypass completed loads. Failed loads and lazy
subset observer timeouts clear the reuse key so the next edit can retry or
sample newly added scripts.

The content script tracks its own loaded FontFace
objects by family. A cleanup pass one second after changes preserves active
panels, pending swaps and resolved Line Change targets, including Sroulette
selections. A popup preparation expires after 30 seconds if abandoned.
When the last use ends, cleanup removes only owned resources, stops lazy
subset observation and invalidates load and readiness keys. Reselecting a
retired family can register it again.

## Custom Font Architecture

- The popup requests the family index from the background. It retrieves and registers CSS on first selection of each custom family. The popup keeps displayed families and two recent previews. Eviction removes owned Google stylesheets or custom styles, revokes their blob URLs and discards any catalog-backed rule text. One-shot WhatFont drafts keep their source text so they can be previewed again.
- The content script requests a single family via `affoCatalogFamily`. See [Derived family catalog](DATA_STRUCTURES.md#derived-family-catalog).
- Live popup configs can include `fontFaceRule`. Saving UI state, domain settings or favorites strips the rule.
- Embedded custom fonts may use WOFF2, WOFF, TTF, or OTF base64 data URLs. `tryCustomFontFaceAPI` detects the data MIME, decodes base64 → ArrayBuffer → FontFace.
- Every site uses the binary FontFace loader. Initial selection matches the configured style and weight, including variable ranges, and filters Unicode slices against the sampled page text. The initial byte budget and serial idle queue still apply.
- While a family has unused faces, one shared observer checks the computed first family, weight and style of text owners after application and on DOM, class, inline style and Line Change marker changes. It batches changed subtrees and yields during long walks. Matching additional variants and character ranges load serially. Observation ends when all variants have been requested or the family retires.

## Firefox Popup Embedded Font Handling

The extension popup converts embedded WOFF2, WOFF, TTF, and OTF base64 font URLs from `data:` to correctly typed `blob:` URLs before injecting their `@font-face` rules. The manifest allows both `data:` and `blob:` in `font-src`, but Firefox extension popups have not rendered the raw `data:` font rules reliably. This is an extension-popup compatibility workaround, not a general claim that Firefox cannot load `data:` fonts.

The popup and content script share `AFFOMessaging.decodeBinaryResponseData`.
It decodes Base64 directly into bytes where supported and uses `atob` on
older engines. In the popup, `ensureCustomFontInjected()` creates a typed
`Blob` and registers its object URL. [First-scan memory use](VARIABLE_AXES.md#first-scan-memory-use)
describes the separate metadata inspection path.

`tryCustomFontFaceAPI()` decodes the same base64 payload to an ArrayBuffer and passes it to `new FontFace(...)`.
