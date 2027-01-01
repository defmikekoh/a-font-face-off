# Popup Architecture (popup.js)

## Firefox Android editor tabs

The Firefox Android action and toolbar both call `openAndroidEditor` in
`background.js`. Each source tab has one editor identified by the
`sourceTabId` URL parameter. Looking up the pair in open tabs lets it survive
a background restart. The editor checks the source URL on return and reloads
its context after navigation. Closing the source removes its editor.

The hostname goal activates the source and leaves the editor open. The
four-stick X activates the source and closes the editor. To support Android
Back even before the first tap, `editor-return.html` starts a real navigation
to `popup.html` and handles the return through `pageshow`. Opening the font
picker or numeric keypad adds a same-document history entry so Back dismisses
that modal first. Desktop Firefox and Chromium keep their native action popups.

## Startup and UI module boundaries

`initializePopup()` coordinates panel cloning, migration/font prerequisites, page context,
state restoration, and named event-binding stages. `restorePopupState()` starts before
synchronous control binding, preserving the existing startup overlap. `restoreInitialFonts()`
and `initializeFontSelections()` retain the font-restoration and select-population ordering;
the page-font draft is applied after saved selections. A fresh Face-off comparison starts with ABeeZee above Zilla Slab.

`AFFOFavorites.create(callbacks)` owns favorites data, ordering, save/load/edit modal
listeners, and drag-reordering. `AFFOFontPicker.create(callbacks)` owns picker behavior and
receives the favorites instance. Both use explicitly supplied popup callbacks and live getters
for changing state, rather than reaching into popup globals. The factories remain plain
scripts; Node tests can create isolated instances without a popup. ESLint does not declare
popup globals in either module, so accidental cross-file dependencies are errors.

### Font-picker search

`npm run gf:update` generates the lightweight picker list and full axis registry
from the same snapshot. The picker reuses stored names only when their timestamp
matches the metadata timestamp and the cache is fresh. Otherwise it opens with
the bundled names. Loading the variable filter reconciles the open picker with
the full registry and keeps existing rows when only the order differs.

The tag sheet edits one favorite, including an unsaved draft in Save. Long-press a saved row in Load or use Tags in Edit. Selecting a tag in Edit enables bulk membership checkboxes. Members only enables independent drag ordering for Quick Pick when search is empty. Load filters combine with search, with synthetic Sroulette choices shown only under All.

Sroulette Serif and Sans share `affoSubstackRouletteSerif` and `affoSubstackRouletteSans` with Options. Membership may overlap. Quick Pick uses the first five favorites until the first write of `affoFavoriteTags`. An explicit empty list stays empty. New members append without a limit. Deleting a favorite removes all memberships. Untagged means no built-in or custom membership.

Favorites initialization, the picker and Sroulette share a single favorites read per popup until favorites or their order change in storage.

The picker builds rows, section headings, and alphabet links once per catalog/favorites change. Opening it awaits current favorites and checks a catalog signature, so changed favorites/custom/local fonts invalidate the cached rows. Search trims the query and compares it with lowercased family names. The picker displays a flat list of exact matches, then prefixes, then other substring matches. Each group preserves catalog order. Clearing the query restores section headings and alphabet links. Both views respect the axis filter and reuse the cached row nodes.

The picker's **Manage axes ↗** link opens `options.html#axis-overrides` in a
tab. Settings selects Custom CSS and scrolls to the scan controls. The
picker reads saved catalog tags for filtering. Selecting an individual font
still discovers its axes on demand.

## Storage Operations

### Panel Helper Module
`popup-panel-utils.js` owns the pure popup panel helpers: `MODE_CONFIG`, panel labels/headings, Sroulette intent wrappers, config equality, applied-state comparison, Third Man In difference counting, and Apply All batch-change planning. `popup.js` keeps DOM reads/writes, browser storage, CSS injection, and event binding.

### Centralized Storage Functions
- `getApplyMapForOrigin(origin, fontType?)`: Retrieve from `affoApplyMap` — single read gets all domain fonts or specific font type
- `saveApplyMapForOrigin(origin, fontType, config)`: Save single font type to `affoApplyMap`
- `saveSrouletteApplyMapForOrigin(origin, target, pool)`: Save an explicit Sroulette intent for `body`, `serif`, `sans`, or `mono` without resolving the sampled font
- `saveBatchApplyStateForOrigin(origin, batchConfigs)`: Batch save multiple font targets or Sroulette intents in single storage write (used by Apply All)
- `clearApplyMapForOrigin(origin, fontType?)`: Clear specific font type or all fonts from `affoApplyMap`

### Storage Access Patterns
- **popup.js**: Read-only callers use `getApplyMapForOrigin()`. Primary write path is via `saveApplyMapForOrigin`, `saveBatchApplyStateForOrigin`, `clearApplyMapForOrigin`, with reads by `getAppliedConfigForDomain` (read-modify-write pattern).
- **favorites.js**: Load Favorites renders Sroulette Serif/Sans as pseudo-favorites above saved favorites for Body and all TMI panels, including Mono, on any page when the corresponding pool has at least one valid favorite. Clicking one marks the panel. Apply writes only Sroulette intent. Save is disabled while a panel is showing Sroulette because the synced state is the Sroulette intent, not the sampled font.
- **background.js**: WebDAV manual domain pull writes directly to `affoApplyMap` when importing `/a-font-face-off/affo-apply-map.json`.
- **background.js**: WebDAV manual favorites pull writes directly to `affoFavorites`/`affoFavoritesOrder` when importing `/a-font-face-off/affo-favorites.json`.
- **content.js**: Read-only — 3 inline reads (page-load reapply, custom font load, storage change listener). Storage change listener diffs `oldValue[origin]` vs `newValue[origin]` before acting. No write operations.

## Config Conversion & Payload Building

### `normalizeConfig(raw)` (config-utils.js)
Single entry point for converting any external config (favorites, domain storage, legacy formats) into canonical format. Handles:
- `fontSizePx` → `fontSize` legacy rename
- `fontSizeScale` → percent-based size scaling, mutually exclusive with `fontSize`
- Coercion to `Number` for all numeric properties (including `letterSpacing` where `0` is a valid value)
- `fontStyle: "italic"` static style preservation; `fontStyle: "normal"` is omitted
- `fontFaceRule` passthrough for backward compatibility (from old stored data; not used in new saves)
- Legacy axis props (`wdthVal`, `slntVal`) folded into `variableAxes`; explicit `variableAxes.ital` stays independent of `fontStyle: "italic"`.

Used when loading from: favorites, domain storage (`affoApplyMap`), any external source.

### `buildPayload(position, providedConfig?)`
Unified async function that builds a complete payload for domain storage / content.js from either the current UI state or a provided config. Does NOT include `fontFaceRule`, `css2Url`, or `styleId` in the payload to eliminate per-domain duplication and derived state:
- `fontFaceRule` comes from the background family catalog on demand.
- `css2Url`: derived at runtime from `fontName` + Google Fonts metadata through `font-url-utils.js`; content.js/left-toolbar.js request resolution from background.js
- `styleId`: content.js computes it as `'a-font-face-off-style-' + fontType` (deterministic, no need to store)

### `getCurrentUIConfig(position)`
Reads current font configuration directly from UI controls. Respects active/unset state — only includes properties for controls the user has activated. For custom fonts, includes `fontFaceRule` from `fontDefinitions` for immediate popup behavior/preview; favorites persistence strips `fontFaceRule` before storage/sync to avoid duplication. This is the canonical "read from UI" function.

### `getCurrentPanelState(position)`
Wraps the UI read with Sroulette awareness and returns one of `{ kind: 'font', config }`, `{ kind: 'sroulette', pool }`, or `{ kind: 'empty' }`. Apply, button-state, and save-disable logic use this helper when a panel may be showing Sroulette, so pseudo-favorites are not mistaken for normal font configs.

## State Management

### UI State Functions
- `loadExtensionState()`: Load from `affoUIState`
- `saveExtensionState()`: Save to `affoUIState`
- `getActiveControlsFromConfig(config)`: Derives active controls as a Set from property presence
- `getActiveAxes(position)`: Derives active variable axes from UI slider state
- `configsEqual(config1, config2)`: Compares two configs using derived active state

### Font Memory (Runtime Only)
Per-panel font setting history, not persisted to storage. Remembers axis/control values when switching fonts within a panel.
- `getFontMemory(position)`: Returns the memory object for a position (`top`, `bottom`, `body`, `serif`, `sans`, `mono`)
- `saveFontSettings(position, fontName)`: Saves current UI config (via `getCurrentUIConfig`) into font memory — only stores active controls
- `restoreFontSettings(position, fontName)`: Restores saved settings from font memory — only activates controls that were previously saved

### One-shot Page-font Face-off
`loadPendingFaceoffPageFontDraft()` consumes and removes `affoFaceoffPageFontDraft` during popup startup. A valid recent draft forces Face-off mode and `applyPendingFaceoffPageFontDraft()` loads its in-memory `fontFaceRule` and variable-axis ranges into the top panel after normal Face-off restoration. The background derives those ranges from the downloaded font's OpenType `fvar` table using the shared [variable font parser](VARIABLE_AXES.md), then supplements them with ranges proven by `@font-face` descriptors. `saveExtensionStateImmediate()` skips the ephemeral top family, preserving the previously saved top selection, while Apply and Save Favorite remain disabled for that temporary family.

### Functions that modify BOTH Domain Storage AND UI State
- `resetAllThirdManInFonts()`: Clears domain storage + resets UI to `null` state
- `applyUnsetSettings(panelId)`: Clears domain storage + resets UI to `null` state

### Functions that modify ONLY Domain Storage
- `clearApplyMapForOrigin()`: No UI changes
- `saveApplyMapForOrigin()`: No UI changes

## Mode Architecture

### `MODE_CONFIG` constant
Data-driven mode metadata defined in `popup-panel-utils.js` and used by `saveExtensionStateImmediate`, `performModeSwitch`, and `modeHasAppliedSettings` instead of per-mode if/else branches.
```javascript
{
    'line-change': { positions: [], stateKeys: {}, useDomain: true },
    'body-contact': { positions: ['body'], stateKeys: { body: 'bodyFont' }, useDomain: true },
    'faceoff': { positions: ['top', 'bottom'], stateKeys: { top: 'topFont', bottom: 'bottomFont' }, useDomain: false },
    'third-man-in': { positions: ['serif', 'sans', 'mono'], stateKeys: { serif: 'serifFont', sans: 'sansFont', mono: 'monoFont' }, useDomain: true }
}
```

### `PANEL_ROUTE` constant
Routing table mapping `(mode, panelId)` → `{ apply, unapply }` functions. Replaces mode-branching if/else chains in `applyPanelConfiguration()` and `unapplyPanelConfiguration()`.

### Panel Positions
The body controls supply the template for top, bottom, serif, sans, mono, and the Line Change replacement editor (`line`). Line Change restores the target configuration from the selected rule.

## Button State Logic

### `determineButtonState(changeCount, allDefaults, domainHasApplied)` (config-utils.js)
Pure function returning `{ action: 'apply'|'reset'|'none', changeCount }`. Shared by `updateBodyButtonsImmediate`, `updateAllThirdManInButtons`, and `updateThirdManInButtons` (TMI branch). Each caller maps the result to its own button text ("Apply" vs "Apply All (3)").

## UI Control Factories

### `getPositionCallbacks(position)`
Returns `{ preview, buttons, save }` callbacks appropriate for a panel position. All previews call `applyFont`; Body additionally calls `updateBodyButtons`, and TMI calls `updateAllThirdManInButtons`. `save` is false because ordinary `applyFont` calls save the UI state themselves.

### `setupSliderControl(position, controlId, options?)`
Generic factory for slider input, text keydown/blur, and value display handlers. Used for font-size, line-height, letter-spacing, and font-weight across all 6 positions. Options: `{ format, suffix, clampMin, clampMax }`.

`setupSliderPreview()` listens for pointer adjustments on the preview region, including dynamically created axis sliders. Basic and variable-axis sliders span the available width inside the drawer. Line Change keeps its editor visible during adjustments. In the other modes, the first range input during a drag makes open drawers transparent and expands the preview. The active grip displays the value. Keeping the drawers mounted preserves native dragging and scroll positions. Release, cancellation, lost capture, window blur or a visibility change restores the editor. Keyboard adjustments keep the editor visible.

Basic and variable-axis sliders share `updateSliderEffects(position, immediate?)`. Each input updates its value display and starts persistence immediately; preview rendering and button checks coalesce to one animation-frame callback per panel. `applyFont(position, { saveState: false })` renders without a second save. Range `change` flushes pending visuals, and text commits/axis resets flush immediately. Enter followed by blur skips an unchanged text value. Axis resets mark the control unset before saving. Mode switches cancel pending visual callbacks; the queue contains no unsent settings, so popup destruction cannot drop a deferred save. Generic TMI control listeners skip ranges because their handlers already update buttons.

### `cloneControlPanel(position)`
Clones the `body-font-controls` template to create control panels for top, bottom, serif, sans, and mono positions at startup. Replaces all `body-` ID prefixes, updates headings (e.g. "Top Font", "Serif"), button text ("Apply All"/"Reset All" for TMI positions), aria-labels, and titles. All 5 panels are cloned before any other initialization code runs.

### `resetFontForPosition(position)`
`resetBasicControl()` uses `BASIC_CONTROL_DEFAULTS` to update a control, its text/value displays, and its unset marker. `resetBasicPanelControls()` applies that primitive to every basic control; `resetPanelAxes()` resets rendered variable axes. These helpers do not save or refresh previews.

`resetFontForPosition()` resets controls and axes, then refreshes the preview. Sroulette uses the same primitives without refreshing the preview. TMI restoration resets its existing subset of basic controls with `{ unset: false }`, preserving active-state markers until restoration completes.

Basic display defaults are 17px size, 1.5 line height, 0em letter spacing, and weight 400. Reset controls remain unset, so these display defaults are not stored as explicit configuration.

### `togglePanel(panelId)`
Face-off, Body Contact, and Third Man In remember their open editors in `panelStates`. `renderPanelStates()` applies visibility, grip highlighting, `aria-expanded`, and preview widths together. Face-off allows one editor at widths up to 599px. Line Change owns its mutually exclusive Sub in and Sub out editors. Tapping the exposed preview closes the current editors in each mode.

## Shell Layout (popup.css / popup-context.js)

The popup is a **three-rectangle flex column** on `body`: `#mode-tabs` (fixed height) / `#preview-region` (`flex:1`) / `#panel-grips` (fixed-height bottom bar). DOM order is tabs/bar/region, so CSS `order` (1/2/3) puts them in visual order.

- `#preview-region` (`position:relative`, the middle rectangle) wraps both `#font-comparison` and the `.controls-panel` overlays. All drawers use `position:absolute; top:0; bottom:0` relative to the region, covering the hostname goal where present and meeting their active grips. Drawers toggle instantly. Only the hamburger rotates 90° over 150 ms, with reduced motion respected. In Third Man In, the Mono grip sits above the favorites button.
- **Sizing contexts.** `popup-context.js` (external, since the extension CSP blocks inline scripts) adds `html.affo-mobile` when the UA is Android. Desktop browser-action panel = fixed `400x600` (it sizes-to-content, so the flex column needs a definite height); Firefox Android and explicit Android popup tabs = `width:100vw; height: calc(100dvh + env(safe-area-inset-bottom))` to fill the viewport edge-to-edge. The bottom bar's `--panel-grips-total` (`--panel-grips-h + env(safe-area-inset-bottom)`) keeps its buttons above the system nav.
- The page-font Face-off opens `popup.html?domain=…&sourceTabId=…` as a TAB (mobile `openPopupFallback` → `tabs.create`); desktop uses `action.openPopup`.
- Face-off is comparison-only and does NOT apply to the page; the old Face-off apply-to-page machinery (apply-top/bottom handlers, `syncApplyButtonsForOrigin`, `refreshApplyButtonsDirtyState`) was removed — it had been leaking `reset-top/bottom` into Face-off based on saved serif/sans state. Apply/Reset remain live only in TMI (`syncThirdManInButtons`) and Body-Contact (`updateBodyButtonsImmediate`).

### Component styling

The permanent light palette lives with each component's base and state rules in
`popup.css`. There is no trailing theme override layer. Rules that need stronger
specificity (including numeric-modal ID selectors) remain next to their components;
responsive and touch-state rules retain their cascade roles.

### Chromium Android native popup

`popup-context.js` adds `affo-popup-panel` alongside `affo-mobile` for Chromium native popups. Vivaldi sizes the window to its content. Using viewport units alone can lock in the initial 320px width or collapse the preview. Before first paint and on resize, non-Edge Chromium Android panels request the available screen width minus 24 CSS pixels and 68% of the available height, capped at 480 × 600. The root requests these dimensions while the body fits within the granted viewport to accommodate zoom and browser bars. At 115% default zoom with bottom tabs on the Note10, Snapshot 8.4 capped the viewport at 357 × 521 CSS pixels. A 52px tab row and 56px footer leave 413px for the preview. Edge uses its WebView height. Explicit popup tabs carrying `sourceTabId` and Firefox Android retain full-viewport sizing.

## Font Application

- `applyAllThirdManInFonts()`: Apply all Third Man In font changes using `saveBatchApplyStateForOrigin()` (1 storage write instead of N) with parallel CSS application

### Line Change and Body Contact

The first tab opens Line Change unless the resolved scope already has Body Contact
settings. Hold the tab (or press Shift+Enter while focused) to switch its mode.
Line Change, Body Contact, and TMI share the existing settings-clearing dialog.
Face-off can be visited while retaining applied substitutions.

The left **Sub out** grip opens the original-family list. The right **Sub in**
grip opens the replacement editor, including load and save favorites. Each panel
has its skater icon beside the title. The heart and list icon between the grips opens the
favorites editor. The goal above the grips displays the active scope.

The middle rink stacks **Preview** above **Substitutions**. Both headings share
the TMI heading underline and spacing. Preview centers the proposed font change
between the skater icons, followed by sample text, Highlight, Apply, and any
status message. A 4 px gap separates this content from the TMI blue divider.
Substitutions uses the remaining space and lists saved rules for the current scope.
Each row has a Favorites-style trash button labeled with its source family.

The Sub in editor clones the standard font controls into the `line` position and
uses the same picker, configuration restoration, preview, and payload builder.
The page content script inventories the first computed family on visible text
owners after restoring its own overrides. Highlight uses ranges for their text
nodes, and Apply styles those owners. Android returns to the page on Highlight.
Clear highlight occupies the inspector's toolbar slot while active, or appears
on the page when the toolbar is absent.
