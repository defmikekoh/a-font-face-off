# Variable Font Axes

## Discovery and control precision

- Google Fonts CSS2 requests include numbered tags such as `SZP1`. Family metadata supplies ranges and defaults. The axis registry supplies steps (`10 ** precision`) and labels and descriptions for axes without curated popup text.
- For custom web fonts, a family entry in `affoCustomFontAxes` takes precedence. Otherwise the background selects a normal face near weight 400 and uses the existing binary cache and OpenType parser. Descriptor ranges supplement missing axes. The popup shares one discovery request per definition. New selections preview immediately, while restoration of saved axes waits for discovery.
- For installed fonts, save the family name under Local Desktop Fonts. Under Custom Font Axes, select the family, choose **Read axes from file**, then review and save the metadata. This reads a user-selected TTF, OTF, WOFF or WOFF2 locally. It does not install the font or scan the system.
- When the registry is unavailable, known axes use preset steps. Unknown axes with small or fractional ranges use 0.01, others use 1. Controls allow continuous values when a step would round a default, endpoint or restored coordinate.
- Only active axes appear in saved configurations. Explicit defaults remain visible in favorite names and previews. Restoration ignores unavailable tags and retains the other controls.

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

WhatFont (`whatfont_core.js`) detects registered axes by reading their high-level CSS properties (`font-weight`, `font-stretch`, `font-style`) and mapping non-default values back to axis tags, since browsers don't expose them in `font-variation-settings`.

- `detectVariableAxes()` checks both `font-variation-settings` (custom axes) AND high-level CSS properties (registered axes)
- Explicit variation settings include default values. Inferred values include non-default weights and widths and explicit oblique angles.
- Face-off preserves the computed CSS weight independently. An inferred weight stays in the basic control. Only an explicit `"wght"` setting activates the axis override. Imported weights outside the usual 50-point grid retain their original values.
- CSS property check skipped if axis already found in `font-variation-settings` (no double-reporting)
- The one-shot WhatFont → Face-off handoff fetches the selected page-font binary and reads its OpenType `fvar` axis records. For WOFF2 files, `page-font-utils.js` parses the table directory and uses the browser's native Brotli `DecompressionStream`; it does not reconstruct unrelated transformed glyph tables.
- Binary `fvar` metadata is authoritative for axis tags, ranges, and defaults. Descriptor-derived `wght`, `wdth`, and `slnt` ranges remain as a fallback and can supplement axes not present in the parsed binary metadata.
