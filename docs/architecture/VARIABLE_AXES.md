# Variable Font Axes

## Discovery and control precision

- Google Fonts CSS2 requests include numbered tags such as `SZP1`. Family metadata supplies ranges and defaults. The axis registry supplies steps (`10 ** precision`) and labels and descriptions for axes without curated popup text.
- Custom web fonts use every `@font-face` rule for the family. The background runs up to two inspection jobs at a time across custom fonts, Google instances and page fonts. Each job reads one binary at a time and deduplicates repeated sources within a family. Disconnecting the inspection port drops queued work and aborts an active fetch. The normal face near weight 400 supplies defaults where available. Each face contributes binary coordinates and descriptor-only axes. The family range spans the minimum and maximum across faces, so a particular face may support only part of that range. Manual metadata overrides the corresponding detected axes.
- In Settings, **Scan installed fonts** calls `queryLocalFonts()` from a user gesture where available. **Scan font folder** reads TTF, OTF, TTC, OTC, WOFF and WOFF2 files supplied by the browser. The popup uses only the saved families. The single-file metadata editor remains available for manual overrides.
- When the registry is unavailable, known axes use preset steps. Unknown axes with small or fractional ranges use 0.01, others use 1. Controls allow continuous values when a step would round a default, endpoint or restored coordinate.
- Only active axes appear in saved configurations. Explicit defaults remain visible in favorite names and previews. Restoration ignores unavailable tags and retains the other controls.

## Custom Font Axis Overrides

In Settings → Custom CSS, choose a family to compare detected ranges, defaults
and named instances with the current JSON draft. Choose **Manage axes ↗** in the picker to open this section directly.
**Scan custom font axes** checks saved web fonts and refreshes the comparison
automatically. If a font was detected elsewhere while Settings was open,
use **Refresh**. Both paths preserve unsaved edits. **Copy detected
axes to editor** adds missing tags only. Press **Save** to apply the edits.
**Clear overrides** removes the manual entries for all families.

The editor checks unique, case-sensitive four-character tags, finite numbers,
strictly increasing bounds and a default inside the range. Invalid entries in
older storage remain editable and are skipped when building controls. A
narrower range or different default is allowed. Undetected tags and bounds
outside a known range produce advisory warnings. Manual tags still appear in
the picker and cannot add capabilities to a font. Unknown metadata is not
evidence that an axis is unsupported. Google metadata and one-shot WhatFont
drafts use their own definitions.

## Picker, presets and animation

The picker loads the Google variable tag index on the first filter request. It combines exact, case-sensitive axis matching with case-insensitive family search. Custom and local definitions take precedence over Google metadata. Selecting a custom family or running **Scan custom font axes** in Settings saves completed discovery in the local family catalog. Future picker sessions can filter by those tags without loading family CSS. Ordinary Google font selection looks up one family and uses the axis registry without constructing the filter index.

**Scan custom font axes** reads the current catalog first and skips verified
families, including static ones, before fetching any family rules. A file in
the progress display is one distinct list of alternative sources within a
family. The background tries supported sources in declaration order and
counts that list once. For base64 data URLs it decodes the binary locally
and uses the WOFF2, WOFF, TTF or OTF parser without a network request.
The progress bar tracks files. The status shows the active family and
remaining family and file counts. **Stop** waits for completed results
to be saved. Closing the Settings tab cancels active work. The summary
counts newly verified, previously checked and incomplete families, plus
any families left after Stop. A later scan reuses completed families
and retries incomplete ones. A single failure shows its family, weight,
style and reason. Select the filename to reveal a selectable URL. Multiple
failures are grouped under a disclosure. Only source lists for which all
alternatives failed produce warnings. Embedded data stays out of the report.
CSS ranges supplement binary metadata and manual overrides still win.

### First-scan memory use

For embedded files the background decodes the header and a bounded table
directory prefix. A valid directory without `fvar` identifies a static
face without decoding the remaining payload. CSS ranges still apply.
Variable fonts require the complete binary. The background uses
`Uint8Array.fromBase64` when available.

WOFF2 has one compressed stream. Both the native Brotli path and the
packaged decoder consume it to the end and verify its declared output
length (up to 64 MiB). Only untransformed `fvar` and `name` table bytes
are copied out. The packaged decoder reuses one set of scratch arrays
and a ring buffer up to 1 MiB plus 37 bytes of decoder slack. A nested
decode gets separate storage. Larger windows and failed decodes are
discarded.

The background shares up to 128 recent SHA-256 keyed binary metadata
results across embedded and remote aliases. It keeps the raw axis
definition separate from each family's CSS and manual overrides.
Failed parses are evicted. Clearing the font cache clears this map.

**Scan custom font axes** uses one inspection port. Where the background
supports dedicated workers, the first uncached parse starts
`font-inspection-worker.js`. Embedded buffers transfer ownership.
Remote files are cloned because pending cache writes or other readers
may share them. The worker returns verified metadata or null. The
receiver restores verification after structured cloning. Only completed
worker results enter the shared cache so disconnecting a scan cannot
cancel a different consumer's parse. The worker terminates on completion,
error or disconnect. Chromium MV3 service workers without a Worker
constructor run the same parser inline.

Settings scans pause after 1 MiB of binary work or 16 ms of inspection,
with delays capped at 24 ms. A quiet interval resets the budget. The
pauses allow input and other browser work to run between files. They
do not force garbage collection or interrupt a synchronous decode.

### Updating bundled metadata

Run `npm run fonts:bundled-axes` after changes to `sil-fonts.css`,
`custom-fonts-starter.css` or the binaries at their URLs. The generator
checks every font and writes `src/data/bundled-axes.json` only after
successful verification. It records the rules' SHA-256 digest, face count,
axis ranges, defaults and any named instances. Matching families use the
packaged results even after a cache clear. Edited rules undergo normal
discovery. For offline regeneration, set `AFFO_FONT_DIR` to a directory
of binaries named by the lowercase hex SHA-256 digest of each URL.

### Presets and animation

The parser resolves OpenType `fvar` instance names against Unicode and Windows records in the `name` table. It matches coordinates in binary axis order. Google web fonts are inspected on demand using a representative subset per style. Some web subsets omit instance records. Presets activate the matching axes, including explicit default values. Configurations store the coordinates, so no instance lookup is needed on restore.

`axis-preview.js` keeps A and B in memory per panel. Unset coordinates use the family default when the other endpoint sets them. Coordinates absent at both ends stay absent. Only the preview element changes during playback and scrubbing. **Use blend** updates the active sliders and follows the usual save path. Switching modes, changing the selection or canceling stops playback.

Optical sizing is independent of `opsz`. Default omits the CSS property, Auto sets `font-optical-sizing: auto`, and Off sets `none`. An explicit `opsz` coordinate takes precedence until reset.

## Dual CSS Strategy

Registered axes (`wght`, `wdth`, `slnt`, and true variable `ital` axes) map to high-level CSS properties (`font-weight`, `font-stretch`, `font-style`) AND are also included in `font-variation-settings` via `buildAllAxisSettings()`. This dual strategy keeps high-level properties for cascade/inheritance while bypassing `@font-face` descriptor clamping (e.g. Google Fonts serving `font-weight: 400` single-value descriptors that silently clamp `font-weight: 470` to 400).

Explicit `opsz` and custom axes use only `font-variation-settings`. Only "activated" axes get applied. Metadata comes from `data/gf-axis-registry.json`.

### Independent weight controls

Basic **Font Weight (`font-weight`)** stores `fontWeight`, the requested CSS weight used for face selection. **Weight (`wght`)** stores `variableAxes.wght`, an explicit axis override for fonts supporting it. Both controls remain independent and can be saved together, including different values. No migration merges them.

- Basic weight only: emit `font-weight`.
- Axis weight only: emit both `font-weight` and `font-variation-settings: "wght"` at the axis value.
- Both active: emit `font-weight` from the basic control and `"wght"` from the axis control. The explicit axis controls rendered weight when supported; basic weight still participates in face selection and applies to fonts without that axis.
- Resetting the axis omits `wght` and returns rendered-weight control to `font-weight`.

`getRequestedCssWeight()` resolves the high-level CSS request, giving `fontWeight` priority and otherwise using `wght`. `getExplicitAxisWeight()` reads only the explicit axis. The popup shows **Overridden by wght: …** beside the basic control when both are active. Preview CSS follows the same rules as page CSS. Bold overrides continue to set both CSS weight and the `wght` axis to 700 while retaining other active axes.

Google Fonts `ital` in a CSS2 URL can mean "request the static italic files for this family"; that does not make it a variable axis. Static italic is stored as the basic primitive `fontStyle: "italic"`. A slider is created only for tags that appear in the family metadata `axes` list, such as `slnt` on the small set of slanted variable families.

### Style, italic design, and slant

`fontStyle: "italic"` requests an italic face. Explicit `variableAxes.ital` controls the selected variable font's italic design and is preserved independently, including 0 (upright) and 1 (italic). Explicit axis values are never folded into the basic style. With no basic italic request, `ital >= 1` also requests an italic face.

`variableAxes.slnt` controls the angle independently of the italic design. OpenType and CSS use opposite angle signs: `"slnt" -10` corresponds to `font-style: oblique 10deg`. The popup, generated/inline page CSS, WhatFont detection, and descriptor-derived ranges use this conversion. Explicit zero requests `oblique 0deg` when no italic face is requested. With basic Italic active, CSS requests the italic face and retains the explicit slant axis.

The popup explains active `ital`/`slnt` axes beside Font Style. Emphasis rules set an existing `ital` axis to 1 and retain nonzero slant. They remove an explicit zero-slant override and let `font-style: italic` select a supported face/axis value rather than guessing −10°. If no axes remain, they emit `font-variation-settings: normal` to clear the inherited override. The browser handles the font's supported range; no derived range metadata is stored in configs.

## WhatFont Axis Detection

Pinning a card with explicit `font-variation-settings` checks the loaded family using the same face selection as Face-off. This can fetch stylesheet and font data. The read-only `affoInspectPageFontAxes` request checks binary axis tags before CSS range merging and leaves the Face-off draft untouched. The card lists unsupported explicit tags, including zero-valued settings. A verified static file supports no axes. When metadata is unavailable the card shows “Axes unverified”. Inferred values from CSS weight, width and style are excluded from warnings.

The pinned title starts with computed CSS weight. When inspection confirms a binary `wght` range, the title uses the explicit coordinate (or CSS weight) clamped to that range. The card retains the requested value and labels overrides and clamping. If the range is unknown or the axis is absent, the title keeps the CSS weight. Display calculations leave the Face-off request unchanged.

WhatFont (`whatfont_core.js`) detects registered axes by reading their high-level CSS properties (`font-weight`, `font-stretch`, `font-style`) and mapping non-default values back to axis tags, since browsers don't expose them in `font-variation-settings`.

- `detectVariableAxes()` checks both `font-variation-settings` (custom axes) AND high-level CSS properties (registered axes)
- Explicit variation settings include default values. Inferred values include non-default weights and widths and explicit oblique angles.
- Face-off preserves the computed CSS weight independently. An inferred weight stays in the basic control. Only an explicit `"wght"` setting activates the axis override. Imported weights outside the usual 50-point grid retain their original values.
- CSS property check skipped if axis already found in `font-variation-settings` (no double-reporting)
- The one-shot WhatFont → Face-off handoff fetches the selected page-font binary and reads its OpenType `fvar` axis records. For WOFF2 files, `page-font-utils.js` parses the table directory and uses native Brotli where supported. Other browsers use the packaged [Google Brotli decoder](https://github.com/google/brotli/blob/v1.2.0/js/decode.js) with a per-font output limit. Both paths skip reconstruction of unrelated transformed glyph tables.
- Binary `fvar` metadata is authoritative for axis tags, ranges, and defaults. Descriptor-derived `wght`, `wdth`, and `slnt` ranges remain as a fallback and can supplement axes not present in the parsed binary metadata.
