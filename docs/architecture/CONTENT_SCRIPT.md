# Content Script Architecture (content.js)

## SPA Hook Infrastructure

SPA navigation hooks (`history.pushState`/`replaceState` wrappers, `popstate` listener) are installed once globally via `installSpaHooks()` with an idempotent guard (`spaHooksInstalled` flag). All code paths register handlers via `registerSpaHandler(fn)` which deduplicates by reference. Focus/visibility listeners use the same pattern via `registerFocusHandler(fn)`. This prevents unbounded listener stacking when fonts are reapplied.

### Module-Level State

```javascript
var spaHooksInstalled = false;       // Guard: pushState/replaceState/popstate hooks installed once
var spaNavigationHandlers = [];      // Array of callbacks invoked on SPA navigation (deduped by reference)
var focusHooksInstalled = false;     // Guard: focus/visibilitychange listeners installed once
var focusHandlers = [];              // Array of callbacks invoked on focus/visibility change
```

- **`registerSpaHandler(fn)`** — Calls `installSpaHooks()`, then adds `fn` if not already registered (indexOf check)
- **`installSpaHooks()`** — Wraps `history.pushState`/`replaceState` and adds `popstate` listener exactly once. All wrappers dispatch to `spaNavigationHandlers` array after 100ms delay.
- **`registerFocusHandler(fn)`** — Adds `fn` to `focusHandlers` if not already registered; installs `focus`/`visibilitychange` listeners once

## Storage Change Listener

The `affoApplyMap` storage change listener resolves the current URL through
`scope-utils.js` in both maps and diffs the selected entries using `JSON.stringify`.
Unrelated hostname or directory changes do not reapply fonts. The popup, toolbar
visibility/early warming, Quick Pick, and browser action title use the same resolver.

For edits within the same scope, Body and TMI compare each panel with its
applied inline config or live stylesheet before scheduling walker and font
readiness work. Observers still track the full entry. Scope transitions,
forced refreshes, changes to comment exclusions and tracked Sroulette CSS
targets bypass this shortcut. Scale cleanup only scans for markers when
the panel previously enabled percentage scaling.

When the owned sheet, selectors and rule count remain stable and neither
config includes a font-face rule, AFFO edits changed declarations through
the CSSOM. Other rule changes rebuild the stylesheet text. CSSOM edits leave
the style node's text unchanged, so `moveAffoStylesToEnd()` writes the latest
rules back before moving a node that the browser may reparse. Popup USER-origin
CSS continues to use separate background tracking.

`refreshPathScope()` runs on SPA hooks and background `tabs.onUpdated` URL messages.
When the selected directory key changes, it removes previous injected CSS, inline
protection, scaling, and style elements before applying the new entry. Inline
properties are snapshotted only on hosts with configured directories, allowing
navigation out of an inline scope to restore the original page styles. A generation
counter prevents an older font download from applying after a scope transition.
Popup and Quick Pick USER-origin CSS is routed through background tracking and
stored as arrays of CSS strings in `storage.session['affoPageCss:' + tabId]`, so
directory cleanup works after the popup closes or the MV3 worker restarts. These
session records are removed on scope cleanup and tab close and are never synced.

For explicit Sroulette domain entries, `affoApplyMap[origin].sroulette` is materialized in memory before reapply, including on Substack. `content-sroulette-runtime.js` owns the materialization and tracked-CSS message helpers; `content.js` decides when to resolve/reapply during page load, storage changes, SPA hooks, and focus hooks. Each explicit target (`body`, `serif`, `sans`, or `mono`) samples a fresh favorite from the configured Substack Roulette serif/sans pool; the sampled font is not written back to storage, so page load and pool/favorite changes can reroll without sync churn. For TMI `serif`/`sans`/`mono` materializations, content.js asks background.js to inject the generated Sroulette CSS with tracked `scripting.insertCSS` calls at author and user origins; background.js tracks that per tab so replaced or cleared Sroulette targets can remove the exact previous CSS. Native Substack Roulette is a separate automatic path used only when the domain has no saved font entry; it applies serif/sans plus its beige and text-dimming enhancements.

## Unified Element Walker

`runElementWalkerAll(fontTypes)` classifies all requested TMI types (serif/sans/mono) in a single DOM pass. Returns a `Promise<markedCounts>` that resolves when the chunked walk finishes (or `Promise.resolve({})` when all types are already completed).

### Module-Level State

```javascript
var elementWalkerCompleted = {};           // fontType → boolean (prevents redundant scans)
var elementWalkerRechecksScheduled = {};   // fontType → boolean (prevents double-scheduling rechecks)
var elementWalkerInFlight = {};            // fontType → Promise (in-flight coalescing)
var lastWalkElementCount = 0;              // element count from last walk (used to cap rechecks)
var LARGE_PAGE_ELEMENT_THRESHOLD = 5000;   // skip timed rechecks at or above this
var WALKER_RECHECK_BUDGET_MS = 100;        // cumulative chunk time limit for timed rechecks
var deferredTmiRoots = new WeakSet();      // collapsed roots awaiting classification
var waitedForMinervaSections = false;      // one startup pause per document
var WALKER_YIELD_BUDGET_MS = 8;            // wall-clock work budget before yielding
var pendingElementWalkerChunks = {};     // fontType → one-shot continuation for a yielded pass
```

### Performance Optimizations
- Full and scoped walks classify a chunk and capture computed boldness before writing its markers. Each chunk commits changes before yielding, pausing for Minerva, or completing. Unchanged markers still count toward the result without another DOM write.
- Scoped walks check excluded ancestors at the root and on resume, then prune excluded subtrees during descent. Candidates still check headings, captions and optional comment exclusions. Full walks retain the additional ancestor checks because their roots can be inside excluded subtrees.
- Single `getComputedStyle` call per candidate element — used for visibility, font classification, and fixed-position UI detection. Ancestor position checks use a per-walk `WeakMap`, so a shared ancestor is measured at most once per walker pass.
- Time-budgeted processing: yields via `setTimeout(0)` after roughly 8ms instead of allowing a fixed multi-thousand-element chunk to monopolize the main thread
- Dynamic subtree scans use the same 8ms budget. `dynamicMutationJob` serializes batches, deduplicates nested roots, and classifies the union of active inline/CSS/scaling TMI types once. Inline protection and size scaling wait for classification; CSS-only TMI takes effect as markers appear. Each continuation checks active types and live roots, resets ancestor-style caches, and restarts traversal if the page removes or moves its cursor into an excluded subtree. Disabling the last mutation consumer cancels the pending continuation and queued roots. These mutation scans use page timers independently of the popup's initial-scan continuation bridge.
- With the shared observer active, full and scoped walks defer hidden subtrees whose computed display is none or content visibility is hidden. Closed details keep their first summary eligible. The observer watches hidden and open attributes and immediately queues only previously skipped roots on reveal. A WeakSet entry is consumed on reveal, so ordinary close and reopen cycles reuse the existing markers. A later scan that skips the root can register it again. Preflight scans without an observer stay eager.
- Mobile Wikipedia pages using Minerva collapsible sections can initialize after the first walk starts. The walker styles the lead first and waits at the first article H2 for up to 1.5 seconds, checking every 100ms through the popup-compatible continuation. The insertion queue shares the wait so parser mutations cannot start a competing scan of the same sections. The walker restarts from the live body once because the page may have moved the heading. It resets counts and retains existing markers.
- Popup Apply reuses completed/in-flight classification rather than invalidating it when only the replacement font changes. Navigation and existing reclassification triggers still clear completion when needed.
- While waiting for a required scan, popup polling dispatches `affo-continue-walker` through `executeScript`, advancing at most one pending 8ms chunk. Firefox Android can suspend source-tab timers while its extension UI is open. The continuation cancels its scheduled timer and runs only once, so returning to the page cannot replay consumed work. Ordinary page-driven scans continue through timers.
- `knownSerifFonts`, `knownSansFonts`, `preservedFonts` are `Set` objects (O(1) `.has()` lookup instead of O(n) `indexOf`)
- Recheck control: ordinary pages get one 700ms safety pass when the walk visits fewer than 5,000 eligible elements and spends under 100ms in its chunks. Time waiting between chunks is excluded. ChatGPT relies on scoped mutation marking. `document.fonts.ready` is registered only while `document.fonts.status === "loading"`. Fonts becoming ready before the pending safety pass share that pass without moving its deadline; fonts becoming ready afterward still trigger a separate recheck. ChatGPT and large or expensive walks retain their font-ready recheck. Once Minerva has wrapped its sections, an active shared observer covers insertions and reveals. When every requested type is observed in CSS mode without font size scaling, Minerva skips both delayed passes because loading a face leaves the computed family list unchanged.
- ChatGPT's initial walk covers each visible, non-overlapping `main` or `[role="main"]` root. Hidden app shells, sidebar history, and the composer are outside that walk.
- ChatGPT's shared observer also watches `characterData` and added text nodes for active non-inline TMI types. Text arriving in an initially empty/short paragraph queues only its unmarked text-owning parent. Pending roots are deduplicated; ChatGPT flushes within a 250ms batch window instead of delaying until streaming stops. Once marked, later tokens do not queue another walk. Other domains retain trailing debounce for insertions.

### Key Functions
- **`getElementFontType(element, computedStyle, scoped)`** — Module-scope classification function. Returns `'serif'`, `'sans'`, `'mono'`, or `null`. Receives pre-computed style from the walker loop. Reads `preservedFonts`, `knownSerifFonts`, `knownSansFonts` from module scope.
- **`runElementWalkerAll(fontTypes)`** — Accepts array of font types (e.g. `['serif', 'sans', 'mono']`). In-flight coalescing: if all requested types already have an in-flight promise in `elementWalkerInFlight`, returns the existing promise instead of starting a concurrent walk.
- **`runElementWalker(fontType)`** — Thin wrapper: `return runElementWalkerAll([fontType])`.
- **`scheduleElementWalkerRechecks(fontTypes, workMs)`** — Accepts an array and filters to types not already scheduled. Ordinary small pages get one 700ms pass. ChatGPT skips timed passes because its live message mutations are handled incrementally. Outside the Minerva exception above, a font-ready pass is attached only when fonts are still loading and runs only if no timed safety pass remains pending.
- **`data-affo-original-font-type`** — Set when the walker first marks an element. Later rechecks prefer this original role over the current computed `font-family`, because the current computed family may be an AFFO replacement font. This prevents Google font loads from causing cross-type applications, such as a serif font applied to sans content, to remove their own markers.

## Element Exclusions and Guards

Both Body Contact and TMI walkers exclude elements that should not have their font replaced:
- **Shared exclusions**: heading subtrees (h1-h6 and descendants), code/pre/kbd, navigation/footer/aside/form subtrees, ARIA landmark subtrees, syntax highlighting classes, small-caps, metadata/bylines, widget/ad patterns, WhatFont compatibility. TMI's article-footer exception is described below; Body Contact continues to exclude all footer subtrees.
- **Substack controls**: Share, Give a gift subscription, and Leave a comment button subtrees are excluded using `p.button-wrapper` metadata. The holiday gift banner row is excluded using its gift link's `holiday-gifting-header` source. These exclusions apply to Body, Body Contact, TMI, and Line Change.
- **Text ownership requirement**: The TMI walker marks elements with direct text nodes, and also `p`/`li`/`blockquote` wrappers whose content is split only across simple inline text descendants (`span`, `a`, `em`, `strong`, `br`, etc.). Large structural wrappers remain unmarked so ancestor font markers do not leak onto excluded descendants like headings, code blocks, or UI controls.
- **Container exclusions (ancestor-aware)**: The full and mutation-scoped TMI walkers reject navigation, page-level footer, aside, form, button, ARIA landmark, guard, `.post-header`, Substack top-bar, interactive modal, and protected drop-cap roots before descending. A `footer` inside an `article` remains traversable because sites such as Marginal Revolution place their comment threads there; the footer container itself is not marked, while eligible prose descendants are classified normally. Fixed-position ancestry is determined from computed styles rather than class names, catching site overlays and banners that omit dialog semantics; results are cached for each pass. On Substack pages, styled `p.button-wrapper > a.button.primary > span` button links are also skipped. AFFO also excludes likely article decks/standfirsts in `article header` when the matching `p`/`div` carries deck-style hints such as `summary`, `subtitle`, `dek`, `deck`, `standfirst`, `subheadline`, or `excerpt`. When the current origin is in `affoIgnoreCommentsDomains`, AFFO also excludes `.comments-page` comment views.
- **Drop cap preservation**: Non-prose elements matching semantic drop-cap hints in `style` (`var(--drop-cap)` or `initial-letter`), exact `class` tokens, `data-drop-cap`, `data-dropcap`, or `data-testid` are excluded as containers. Semantic prose hosts (`p`, `li`, and `blockquote`) remain eligible so paragraph-level `dropcap` classes that style `::first-letter`—including New Yorker section openings—do not suppress AFFO for the entire paragraph. Dedicated decorative initials such as Guardian spans using `var(--drop-cap)` remain protected. A `data-drop-cap`/`data-dropcap` node with two or more direct prose siblings is treated as a structural story container rather than a protected glyph wrapper; single-paragraph and dedicated-glyph wrappers remain protected. Exact class-token matching avoids rejecting article wrappers with generated classes such as `dropCap-hash`.
- **TMI text sizing selectors**: Font family applies to all marked TMI elements. Font size, line height, and letter spacing use a narrower text selector that includes marked `p`, `span`, `a`, `em`, `i`, table cells, list items, plus marked `div` and `blockquote` containers. The `div`/`blockquote` cases matter because the walker can mark them when they directly own prose.
- **Percent font-size scaling**: `fontSizeScale` is applied by content.js, not as cascading `%` CSS. Body Contact scales eligible text owners, article decks and x.com tweet author clusters. Headings retain their original size. Scaling structural containers could compound the size change on descendants. The content script records each target's original computed `font-size`, writes the scaled px value inline, and restores the prior inline value when scaling is removed. Initial/config/navigation/focus applies may query the full active scope. Mutation dispatch scopes scaling to new roots. Inline Body Contact collects scale targets during queued work. CSS-only consumers use `applyFontSizeScaleInRoots()`. Only changed values are written and existing scaled nodes are not restored and rewritten on every streamed addition. A late inline descendant already inheriting the same scaled px size from a marked ancestor is left to inherit rather than being scaled a second time.
- **ChatGPT scope**: On `chatgpt.com` and subdomains, Body Contact/Body selectors target descendants of semantic `main` / `[role="main"]` content; TMI starts from that content and rejects out-of-scope candidates before computed-style reads. Private message attributes are not required. In addition to normal UI exclusions, headers, toolbars, role buttons, editable subtrees, textboxes, form controls, and dialogs are excluded. Body CSS does not style the main container itself, avoiding inherited overrides from that root into excluded UI. Ordinary main-area text such as disclaimers can be eligible. The shared observer remains attached to the document so replacement main containers are handled by the existing batched mutation scans.
- **Guard mechanism**: Elements (or their ancestors) with class `.no-affo` or attribute `data-affo-guard` are skipped entirely by both walkers and by all CSS selectors (Body, Body Contact, TMI). The `data-affo-guard` attribute is used on the quick pick overlay (`left-toolbar.js`) and each top-level WhatFont overlay (`whatfont_core.js`) to fully isolate extension UI from its own font overrides, including x.com's hybrid inline-apply path. CSS selectors include `:not([data-affo-guard]):not([data-affo-guard] *)` to exclude guarded containers and their descendants
- **Preserved fonts** (`affoPreservedFonts`): Icon font families (Font Awesome, Material Icons, bootstrap-icons, etc.) are never replaced. Configurable via Options page; checked against computed `font-family` stack
- **Implementation difference**: Body Contact uses CSS exclusions. The X inline path checks excluded branches during traversal. TMI uses runtime checks in the element walker or its X selectors.

## Captions, formulas and headings

`AFFO_SPECIAL_TEXT` in `config-utils.js` includes the holiday gift row and Leave a comment wrapper to preserve inherited typography. It also identifies caption elements and common caption classes, MathML, KaTeX, MathJax, LaTeXML formulas and HTML and ARIA headings, including those that inherit from a mixed prose container. Body Contact and TMI exclude those subtrees from replacement and percentage sizing. Line Change skips them when collecting and replacing families. Regular prose in the same article remains eligible.

A child can inherit a changed face even when no replacement selector matches it. `content-text-protection.js` records the computed family, size and line height of the outer protected element before applying typography, preserving relative sizing inside formulas. It watches for additions while a panel or Line Change is active. Reset restores the prior inline values and priorities unless the page changed them. Measurements are document-local and never synced.

## Automatic typography priority

Body Contact and TMI reserve the `affo-text` layer at the start of the document head. Important declarations in earlier layers outrank both later layers and unlayered important declarations. The order statement stays at the front while the actual panel sheets can move to the end for normal declarations. Compatible edits update the nested CSSOM style rules directly.

Body Contact gives configured typography important priority on eligible paragraphs, list items, blockquotes and nested spans, links and underlines. TMI gives this priority to matching font-type markers. Outside direct prose containers, elements with an inline font family or font shorthand keep ordinary priority. Existing target and link color exclusions still apply. Both modes write percentage sizes as inline important pixel values and check the same priority during recovery. Unset line height stays under site control.

Reapply starts font fetching immediately but delays the visible CSS change until the configured face is ready. Immediately before that change, the content script captures a readable viewport anchor and restores its offset after layout, avoiding a late fallback-to-webfont reflow that can displace or reset a scrolled article.

## Inline-Apply Infrastructure

Shared infrastructure for domains configured for inline style application. A single MutationObserver and a single polling interval serve all active font types.

### Module-Level State

```javascript
var inlineConfigs = {};         // fontType → { cssPropsObject, inlineEffectiveWeight, expiresAt }
var sharedInlineObserver = null; // single MutationObserver for all inline types
var sharedInlineTimers = [];     // shared timer IDs (monitoring intervals, switch/stop timers)
```

### Key Functions
- **`ensureSharedInlineObserver()`** — Creates the shared MutationObserver on first call. Callback loops `addedNodes` once, then iterates `Object.keys(inlineConfigs)` to match selectors and apply per-type protection.
- **`ensureSharedInlinePolling()`** — Creates shared polling timers (frequency ramp: fast → slow → stop) on first call. Each tick verifies sentinel elements for all active types before requesting any full rewrite.
- Hidden tabs cancel periodic timers through one document visibility listener; mutations or explicit Apply do not start polling while hidden. The lifecycle deadline still expires on wall-clock time. `resumeInlineStylesOnFocus()` drops expired configs, preserves full focus-recovery styling, and resumes polling only while monitoring remains active. The elapsed fast/slow phase is preserved across visibility changes. Explicit Apply and mutation-driven styling remain available while hidden.
- **`reapplyAllInlineStyles()`** — Shared SPA/focus handler. Polling skips types whose sampled protected values are intact; TMI recovery checks every candidate and protects only damaged targets. Concurrent recovery requests share a promise, with a full-recovery request preserved if it arrives during polling recovery.
- **`checkExpiredInlineTypes()`** — Removes types whose `expiresAt` has passed from `inlineConfigs`. Calls `cleanupSharedInlineInfra()` when no types remain.
- **`cleanupSharedInlineInfra()`** — Disconnects the shared observer and clears all shared timers.

### Selector Routing
- **`BODY_EXCLUDE`** — Effective chain assembled by `getBodyExcludeSelector()`: heading, code, button, navigation/form/landmark, guard, `.post-header`, `.comments-page`, article-deck, and drop-cap exclusions.
- **`isXCom`** — Boolean: whether the current origin is x.com or twitter.com. Controls hybrid selector routing.
- **`getAffoSelector(fontType)`** — Central dispatch: Body mode uses `BODY_EXCLUDE`; TMI mode uses `getHybridSelector()` on x.com or `[data-affo-font-type]` elsewhere.
- **`getHybridSelector(fontType)`** — Returns broad, x.com-specific CSS selectors matching elements by semantic structure (`data-testid`, `div[role]`, tweet patterns) rather than walker-placed marks. See `XCOM.md` for details.
- **`usesHybridInlineTmiSelectors()`** — Makes x.com hybrid targeting the sole TMI classifier during inline apply, so walkers are skipped for initial apply, mutations, SPA navigation and scaling. Custom font completion on X does not replay the initial apply.
- **`HYBRID_GUARD`** — Constant: `:not([data-affo-guard]):not([data-affo-guard] *)`. Applied once to the grouped hybrid selector via `addHybridGuard(sel)`.

### Style Application
- **`applyAffoProtection(el, propsObj)`** — Applies all CSS properties from `propsObj` to an element with `!important`, plus `--affo-` custom properties and `data-affo-` attributes for resilience. Existing matching values are left untouched to avoid redundant style/attribute mutations.
- **`prepareInlineProtection(propsObj, effectiveWeight)`** — Prepares normal/bold property entries, comparison/write records, and bold axis overrides once per inline config. Records include the raw string, CSSOM-serialized value, priority, custom-property name, and metadata attribute name; the per-element path does not rebuild strings or consult the normalization cache.
- **`inlineBodySteps()`** — Initial application, mutations, and recovery use the same queue. Body observes mutations before yielding. Eligible `strong` and `b` elements use the prepared bold records when a weight is requested. The writer and verifier share those records and the prepared color, preserving link exclusions. Recovery checks typography and percentage scaling independently. Scale-only configurations restore prior protected declarations without stamping new typography. Measurements and size writes follow the typography pass.
- **`applyTmiProtection(el, cfg, isBold)`** — Uses the prepared normal or bold properties. Boldness comes from the prior bold marker or computed font weight, snapshotted before writing the target batch; non-bold results are not cached across node reuse.
- **`canonicalInlineValue(prop, value)`** — Uses a detached CSSStyleDeclaration and a bounded 256-entry cache to compare browser-serialized values. Both unchanged-write checks and recovery use it, so harmless font-family quote removal and hex-to-RGB color serialization do not trigger repairs. Custom property strings retain their original values. Recovery also verifies protection metadata and prepared bold axes.
- **`applyTmiProtectionBatch()`** — Collects all ready groups before its first queued read. Mutation groups span all affected roots and active TMI types; recovery groups span all ready types needing verification. The batch snapshots boldness for groups with weight overrides before writing any group and deduplicates overlapping roots within each group. Ready initial applications can share the same pending batch; callers arriving after reads begin start another batch rather than extending the current snapshot. Resetting one type cancels that group's work without discarding other live groups. Recovery processes ready groups before waiting for an in-flight Apply, then verifies that completed type separately.
- **`queueInlineWork()`** — Runs Body Contact traversal, TMI filtering and boldness reads, protection writes, and size-scaling read/write passes through one shared queue with an 8 ms budget. Continuations alternate a private `MessageChannel` task with an animation-frame callback on visible pages, avoiding nested timer delays while giving rendering regular opportunities. Hidden pages use message tasks; a visibility listener wakes a frame requested just before the page hid. Sequence IDs discard old messages when the popup bridge already consumed a continuation. The budget is checked between elements; native selector queries and individual DOM operations cannot be interrupted. All boldness reads for a target batch precede its writes. Config identity cancels obsolete work after replacement, removal, or reset; disconnected/guarded targets are skipped when resuming. Mutation dispatch awaits application before scaling and draining the next batch.
- **Shared discovery and deduplication** — Ordinary pages query marked targets once per distinct root and partition them by font type. On x.com, panel-specific selectors reserve overlapping targets for Mono, then Serif, then Sans. Within a batch, groups sharing a config verify and write each eligible element once; an intact repair-only check never suppresses a full Apply request.
- **Recovery scaling** — Size verification uses the actual scaling selector and recognizes descendants intentionally inheriting a scaled ancestor's size. This avoids polling repairs for marked non-targets and inherited sizes. Repair batches pass their size results to the scaling phase, skipping intact checked elements while retaining damaged targets and unmarked links/emphasis descendants. A concurrent full Apply disables this shortcut. Size-only repairs do not rewrite typography.
- **Follow-up work** — The batch resets only headings inside protected text. It marks those resets for restoration when the inline configuration is removed. Scaling still measures after typography/heading changes; empty scale and scale-cleanup target lists do not enqueue jobs.
- **Apply completion** — `applyInlineStyles()` returns a promise recorded on the active config. Viewport-anchor restoration waits for it, and popup font-swap polling can advance one queued chunk through `affo-continue-inline` when source-tab work is suspended. Non-inline scaling retains its synchronous path.

## Bold Override Strategy

Bold elements (`<strong>`, `<b>`, or elements with computed `font-weight >= 700`) only need `font-weight: 700 !important`. Registered axes (`font-stretch`, `font-style`) inherit from the parent element naturally via CSS cascade. Custom axes are included in the bold rule's `font-variation-settings` if any exist. The TMI walker stamps computed-bold marked nodes with `data-affo-was-bold="true"` so CSS-mode TMI can keep marked links/spans out of the non-bold rule, and inline reapply cycles can detect them without re-reading computed style every time.


### Apply After Parsing startup

The main content-script group loads at `document_start` and normally starts as
soon as head and body exist. Exact hostnames in `affoApplyAfterParsingDomains`
wait for `document.readyState !== 'loading'`. The unset default is an empty list:
early application is enabled everywhere. Wait For It takes precedence and
suppresses automatic application.

At document start, `content-startup.js` shares one in-flight application map read
among early font warming, the toolbar and the main content script.
Font settings and toolbar geometry load independently in parallel.
Local changes invalidate pending settings during parsing. The main script
releases the shared snapshot once the DOM is ready for application. Toolbar
visibility reuses the decision for the current URL and Substack detection
result until inputs change. Roulette pools and favorites are fetched on demand.
Custom font definitions load on the first font request. Fresh unconfigured
documents skip style cleanup. Reinjection, scope changes and storage removals
retain their cleanup paths.

Both paths use the same initialization, saved-config restoration, font-readiness
gate, and observers. Early TMI mutation batches use a bounded debounce while
parsing, followed by a DOMContentLoaded safety scan for newly populated text.
The walker retires completed scans after registering their promises, even when
the initial scan finishes synchronously. The safety scan retains original-font
markers. Inline Apply checks both Body Contact and TMI for text that appeared
during parsing. Late site CSS can still cause
temporary mismatches; early application adds work during page startup and can
cause layout shifts. Settings changes take effect on the next navigation/reload.

Options and Quick Pick expose Apply After Parsing. Enabling it removes the
current hostname from Wait For It; Wait For It remains in Options.
The former Apply Early setting and its sync files are no longer consumed.
Old allowlists cannot express the new exclusion policy and are not inverted or
migrated; all domains start early unless explicitly added to the new list.

## Line Change

When a scrolled page needs a synchronous rescan, restoring original fonts
can briefly shorten the document. The browser may anchor to a temporary line
box or clamp the scroll offset near the end. A resulting scroll event can
trigger another scan on sites with reading progress controls.

Line Change temporarily sets `overflow-anchor: none` on the root through a
stylesheet and checks visibility without requesting client rectangles for
ordinary text owners. After repainting, it corrects any vertical offset change
over half a CSS pixel with an instant scroll. It removes the sheet before
resuming observation. No correction runs across frames, on first application
or when clearing the rules.

On `www.thedeepview.com/articles/` pages with saved Line Change rules,
`page-deepview-scroll.js` temporarily wraps the page’s `scrollTo`. Closed menus
mounting during startup restore an empty body offset as negative zero, which
resets early scrolling. The guard skips only `(0, -0)` while scrolled down on
the initial path. It expires at load or after 10 seconds, whichever comes first.

With no active Line Change rules, highlights or painted elements, source
listing counts visible text by first eligible family and yields between batches.
Concurrent requests share a scan. Only the sorted names and preferred family
remain for up to 15 seconds. DOM mutations, stylesheet loads, resizing and
settings changes invalidate the result. A change during a scan allows one
retry. Active replacements still need the original source index.


Line Change rules may target a concrete font config or a Sroulette pool intent.
Pool intents are sampled from the corresponding favorite pool at runtime and are
not replaced with the sampled config in storage.

`content-line-change.js` groups visible, nonblank text nodes by their immediate
owner and reads each owner's first eligible computed font family. For example, selecting
Arial matches `Arial, sans-serif` and skips `Georgia, Arial, serif`. Each scan
restores previous Line Change styles before measuring, so replacing Arial with
Georgia does not make that text eligible for a Georgia rule.

`font-detection.js` indexes declared faces from `document.fonts`, including
unloaded subsets. It skips a leading family only if every range on every face
falls within recognized emoji or private-use blocks, or the family is in
`affoDetectionSkipFonts`. Unknown coverage remains eligible. An entirely skipped
stack has no Line Change source. WhatFont retains the full stack for display
and canvas comparison and starts candidate selection at the first eligible
family. When none qualify it displays the original first family.

For `XEmojiOverrides, TwitterChirp, Arial`, a TwitterChirp → Lora rule produces
`XEmojiOverrides, Lora, Arial`. Only stacks with a skipped prefix retain the
original tail. CSS rules for each stack variant share the source's edits.
A preserved family anywhere in the stack still blocks replacement.

The scan visits each visible text owner once and counts additional text runs
as it encounters them. It caches subtree exclusions separately from owner-only
checks. Descendants of a fixed overlay stay excluded, while an owner-only
class on a parent does not hide otherwise eligible children.
Each scan caches parsed family stacks and preserved-font checks by the full
computed family string. `content-line-styles.js` builds a property set for each
source and shares it until scaling or inherited overrides need a private copy.
One stylesheet prepended to the head holds replacement, line-box and protection
rules in the early `affo-text` layer. Paragraphs, list items and intermediate
inline wrappers such as the link in `p > a > u` use their own original family
to select line-box properties (family, size and line height). Percentage sizes
use each wrapper's original computed size. These wrappers do not add source
characters to the family list. Only generated tokens enter selectors. CSSOM sets each value individually
with the existing Line Change important priority. Repeated child protections
share declarations even when the child has a substitution of its own. The
root attribute `data-affo-lc-active` enables the sheet. Full restoration removes
that attribute, the sheet and owned markers. Scoped scans restore only their
branch and reuse the sheet.

Once a scan settles, a same-scope edit with unchanged source and property
sets can update CSS declarations in place. Source names identify rules even
when the popup reorders them. No owner rescan or marker rewrite is needed.
Changes in property coverage can invalidate child protection, so they require
a new measurement. Pool sampling, highlighting, pending work, forced refreshes
and changes to inline exceptions also retain the full path.

For percentage-only edits of existing scaled rules, LC validates the current
inline sizes and priorities before changing anything. Each affected owner or
line box uses its original measured pixels times the new scale. Unchanged
sources and inheritance guards keep their declarations. Pending mutations,
detached owners, lost priority and changes to other properties require a rescan.
The original measurement follows the same invalidation rules as the source
index. CSSOM edits that do not produce an observed mutation or resize can go
undetected until a refresh.

Inline Apply domains, unavailable stylesheets, percentage-scaled
targets and elements with conflicting inline important declarations keep
the inline writer and its restoration snapshots. Each sheet admits up to 128
distinct protection rules. Additional combinations stay inline to bound
growth during incremental scans.

While rules or highlights are active, a separate document-local map records
each visible text owner's original family and non-whitespace character count.
The popup can request the family list and most common family without restoring
styles or measuring the page again. A partial scan replaces the entries under
its roots. A full scan clears the map. A list request drains pending edits or
restarts an incomplete scan before returning results. Without rules or a
highlight, each list request measures the current document and releases the map.

The text walker prunes collapsed `hidden` subtrees, including
`hidden="until-found"` with computed `content-visibility: hidden`. Descendants
can still report layout rectangles in this state. CSS overrides that make the
element visible are respected. A closed `details` retains its first summary.
Changes to `hidden` or a disclosure's `open` attribute update the affected
branch. A paragraph, painted ancestor, active highlight or ChatGPT scope can
require a broader pass. Families found only in closed sections appear in the
picker after expansion.

For an independent `hidden="until-found"` section, Line Change keeps the
replacement markers or inline styles on collapse and moves the original source entries out
of the visible index. Reopening the unchanged section restores those entries
without a scan or style writes. A queued edit inside a closed section expands
to the whole section before restoration. Global scans, including structural rule,
stylesheet and highlight changes, clear retained entries and restore original
styles. Nested disclosures, active highlights, pending scans and painted
ancestors keep the normal restore-and-scan path. Ordinary semantic sections
inside an article can still reuse their styles.

On Wikipedia, class and inline style changes inside `#centralNotice` or a
`.frb` fundraising banner rescan the banner when it has no painted ancestor
and highlighting is off. This assumes banner animations do not change the
article's typography. Stylesheet changes still refresh the full page.

Text-only edits outside paragraphs rescan the text owner and its painted
ancestor chain. Class and style changes within articles, sections, figures
and list items use the same local approach. Empty placeholders replaced by
text-free media can skip a scan when no inheritance guards need updating.
Changes inside excluded headings, headers, navigation, buttons, selects and
textareas skip scans unless they affect a stylesheet. When a fragment appends
new elements, interleaved HTML comments and blank text do not expand the scan
to the whole document. These optimizations assume
local changes do not restyle unrelated text through sibling selectors or `:has()`.
ChatGPT keeps its main-root checks. Highlight updates rebuild the complete
range set. Queued roots are deduplicated by walking their ancestors once per
batch, so sibling insertions do not require pairwise containment tests.

On Android, the initial apply samples viewport points for visible paragraphs and
processes those paragraphs first. Paragraphs with a text-owning ancestor stay in
the main pass so inherited styles are measured together. The main pass skips the
paragraphs already processed. Both phases use 8 ms slices and pause during
scrolling. The main read pass yields to the event loop between slices without
waiting for another animation frame. The viewport pass and subsequent write
batches continue on animation frames. Fresh insertions and newly revealed hidden sections
use the same budget when they can be styled independently. A single newly
revealed branch with paragraphs also prioritizes visible paragraphs inside it.

At the top of a page, the same viewport samples also look for an article
body via `[itemprop~="articleBody"]`, `.entry-content`, `.wp-block-post-content`,
`.post-content` or `.article-body`. Android prioritizes the whole body if the
samples hit exactly one such container, it contains all priority paragraphs,
it has at most 40 descendant elements and it can be measured independently.
This includes short posts where all samples hit a list between paragraphs.
Long articles, multiple sampled bodies and scrolled pages keep paragraph
priority. The main pass skips the subtree already processed.

For an isolated Android reveal, Line Change starts the first chunk at the end
of mutation delivery when scrolling is quiet and no scan is active. It checks
at most 512 entries across painted elements, sources and parked sections to
confirm the branch needs no restoration. Larger maps or any overlap keep the
normal scheduled path. An independent first paragraph gets its own pass using
`checkVisibility()` to avoid requesting geometry before styling. The existing
range check still handles `display: contents`. Viewport hit testing resumes on
the next frame. Both the viewport and the main pass skip that paragraph.

On mobile Wikipedia with the Minerva collapsible layout, the first full
Android scan lets the page wrap sections after styling the viewport. It checks
every 75 ms, waiting for section wrappers and 150 ms without a global change,
up to 1.5 seconds once per document. Mutation observation stays active during
the wait. Pending setup changes refresh the viewport before the first main
traversal, preserving the usual retry for later invalidation.

Most mutations during a scan queue another pass. If a global mutation
invalidates startup measurements before the main write phase, the scanner
discards them once, refreshes the viewport and retries in chunks. A long,
invalidated traversal can stop early after 150 ms without another global
change. The one-retry limit allows progress on pages with continuous
updates. Head metadata and AFFO font-face insertions skip rescans.
Stylesheet loads trigger a refresh.
Existing replacements are restored, measured and repainted in one callback to
avoid showing original fonts between frames. ChatGPT uses its existing content
roots for the full pass.

The Advanced Options setting **Substack Roulette Line Change** supplies a
global source/replacement rule list on Substack pages with no saved domain font
entry. When enabled, it replaces native serif/sans roulette sampling; targets
may be font names or the Sroulette Serif/Sans pools. Roulette's beige background
preference remains active.

`content.js` resolves Line Change rules at startup, on scope changes and on
settings changes. Any saved scope entry takes precedence over automatic
Substack rules. The popup reads the active rules and lists automatic pairs
as read-only. Saving a substitution creates a scope override. Removing the
last override restores automatic rules when the scope entry is removed.

The Line Change runtime keeps each pool selection for the current document,
scope, rule source, original family and pool while its eligible favorites
stay the same. Late pool reads are discarded after a newer configuration.

Before matching, Line Change applies the shared font-application exclusions:
heading trees, code and syntax highlighting, page chrome and controls, ARIA
landmarks, guarded extension UI, drop caps, article decks, fixed-position UI,
WhatFont overlays, metadata/widget patterns, configured comment views, and
preserved font families. Its text-owner scan and first-family source matching
remain Line Change-specific; it does not use TMI's serif/sans/mono classification
or marker attributes. On ChatGPT, Line Change starts its text scans at the same
visible main roots as TMI and skips unrelated document mutations. It excludes
`.thread-composer-column` and ignores composer-only mutations so resizing the
recap card cannot repeatedly trigger full scans. It still
rescans when content roots are mounted, removed, or revealed.

Highlight builds CSS Highlight ranges from those text nodes. Apply uses the same
family comparison and assigns shared CSS markers or inline overrides. Child
elements retain their original inherited properties where needed. While rules or
a highlight are active, DOM changes trigger a new scan. Clear highlight removes
the page marking independently of saved rules.
