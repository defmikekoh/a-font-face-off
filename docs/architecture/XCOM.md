# x.com Special Handling

X defaults to normal stylesheet application with the shared FontFace loader. Body Contact uses the standard body selectors. Third Man In uses the element walker for both font assignment and percentage scaling. Inline Apply is opt-in. An existing saved list containing `x.com` keeps it enabled.

## Font loading

Background script fetches WOFF2 with unicode-range filtering. At `document_start`, the toolbar avoids page-level Google Fonts `<link>` injection and instead asks the background runtime to resolve the configured family and warm its current-weight Latin WOFF2 in IndexedDB. This overlaps network/cache work with page parsing without exposing a stylesheet to x.com. Google Fonts only load the configured weight plus 700 for bold descendants, prioritize the configured weight within each subset group, and register `FontFace` instances with CSS-derived `font-weight`, `font-style`, `unicode-range`, and `font-stretch` descriptors. Custom families use the [shared variant and subset selection](FONT_LOADING.md#custom-font-architecture).

## Optional Inline Style Application

Direct DOM element styles with `!important`.

TMI resolves bold weight and variation-axis overrides before writing protected properties, so an unchanged bold element is not rewritten to the configured weight and back to 700 during recovery.

When a panel requests a weight, its TMI target batch snapshots computed boldness before writing any styles, preserving inherited weights without interleaving reads and writes. Panels without a weight request skip these reads. Non-bold results are not cached across updates because x.com may reuse an element with different typography.

The normal application waits for font readiness. On X, custom face completion skips the extra test element and delayed reapplication. Later variants register in `document.fonts` under the family already applied to the page.

## Hybrid CSS Selectors

`getHybridSelector(fontType)` returns broad, x.com-specific CSS selectors (targeting `data-testid`, `div[role]`, tweet patterns, etc.) instead of `[data-affo-font-type]` attribute selectors. The hybrid selectors match elements by semantic structure so inline-apply, MutationObserver, and polling can re-find and restyle elements without relying on marks persisting.

Each panel groups its selector alternatives in `:is(...)` and applies the guard exclusion once to the whole group. Guarded elements and their descendants remain excluded during initial application and mutation recovery.

Routed via `getAffoSelector()` which checks the `isXCom` flag. When x.com is also configured for inline apply, the hybrid selectors fully own TMI targeting: initial apply, mutation handling, SPA navigation and font-size scaling all skip the element walker.

The resolved configuration determines ownership before the fonts finish loading. Mono reserves code, preformatted text and explicit monospace matches. Serif reserves its remaining matches (including article spans and paragraphs) ahead of Sans. With a single panel the original selector is unchanged. Adding or removing a TMI panel restores prior inline values and sizes before reassigning targets. Editing a font within a panel keeps the other panels in place.

Hybrid selectors find candidates; inline application and percentage scaling then omit empty structural wrappers whose HTML children are already candidates. Elements owning text stay eligible, as do wrappers around unmatched HTML children that may need inherited typography. Mono targets retain their original coverage. Sentinel polling samples protected eligible candidates, so intentionally skipped wrappers do not cause repeated repairs. Added text nodes and character-data changes revisit their nearest active hybrid candidate, including short labels and previously empty elements.

Body Contact uses the same wrapper test for divs and spans while preserving the body, paragraph line boxes, semantic elements and SVG text. Icon paths and empty SVG containers skip protection. Added or edited text can make an empty wrapper eligible. Polling checks only eligible samples and expects percentage markers only on size targets.

Body Contact enumerates each affected subtree once and checks exclusions as it goes. While a chunk runs, a child can reuse its parent's branch exclusion result. After yielding, the next chunk checks ancestry again in case X moved a node. The traversal collects separate size targets before skipping wrappers and headings for typography. This avoids a second full selector query. Focus and navigation recovery verify each eligible element, repairing only damaged properties or sizes. Semantic bold elements use the same prepared 700 weight and variation settings during initial application, streaming and repair.

Body Contact percent font-size scaling also explicitly includes tweet author clusters (`article [data-testid="User-Name"]`) and their text-bearing descendants so display names, handles, and timestamps scale with tweet body text.

## Inline Apply SPA Resilience

Single shared MutationObserver + shared polling interval for all active font types (via `inlineConfigs` registry), plus History API and visibility hooks. Mutation work is scoped to newly added roots. Polling checks a small set of sentinel elements first and only performs a full query/rewrite when protected inline values have changed. Rewrites themselves compare current values before touching style/attribute state. The shared text protection module preserves heading typography. Per-type expiry is tracked via `expiresAt` timestamps; shared infrastructure disconnects when all types expire or are removed.

Moving focus between page controls skips recovery. Window focus and visibility restoration retain full recovery. Navigation and focus recovery share handlers for inline application and percentage scaling. Inline recovery scales its own types; the remaining scale-only types run separately, including after inline configurations expire.

Lazy Google font subsets use one additional shared observer across fonts. A bounded debounce collects added/changed roots, drops detached and nested duplicates, and samples visible code points once across those roots. All registered fonts select subsets from that sample; no per-font whole-page rescan is needed. Each font retains its own timeout, and the last removal disconnects the observer and clears queued roots.

## Line Change

Line Change uses its own text-owner observer. On x.com and its subdomains,
it compares the old and current inline declarations after removing `transform`
and `opacity` from a detached CSS declaration. Animation-only changes skip
the scan. Changes to other declarations, including removal of a replacement
font, still follow the normal scan path.

Changes inside excluded controls, sidebars and dialogs skip the observer's
scan queue unless they affect stylesheets. The observer tracks changes to
`role`, `aria-modal` and `contenteditable` so that text entering or leaving
an excluded region is reclassified. Class and style edits normally rescan
the affected subtree, including the enclosing paragraph and any painted
ancestors that supply inherited replacements. The document, body, direct
body children, main containers and stylesheet nodes keep the broader scan.

On touch screens, height-only resizes from browser toolbar movement skip
the scan even with a desktop user agent. Width changes still trigger a scan.
Line-box matching stops at the article boundary so a timeline list item
does not couple post text to video controls. Detached controls within a
video group follow the same cleanup rules as detached articles.

Line Change matches the post text container and intermediate inline wrappers
as line boxes. Auto-translated posts may omit both `lang` and
`data-testid="tweetText"`, so also match `div.whitespace-pre-wrap.letterforms-chirp`.
In Firefox a single inline span can report the replacement
while interior lines between newlines still use the original glyphs.
For multiline text-only inline spans with the same target as their post
container, a tracked `display: contents` declaration lets the surrounding
line box supply the metrics. Measure individual text ranges on retest.

When X removes an independent article, article wrapper or excluded UI element,
Line Change restores the detached subtree's original styles, drops its source counts and
queues any replacement elements. This leaves unrelated tweets untouched and
allows X to reuse the removed nodes. Connected moves, stylesheet changes,
painted ancestors, paragraphs, parked sections, in-progress scans and active
highlights retain the normal removal handling.
