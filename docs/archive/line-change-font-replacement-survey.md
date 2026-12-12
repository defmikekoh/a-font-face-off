# Line Change · Source survey before Round 8

Static review of Chrome and Firefox extension implementations. No extension was installed or executed. GitHub links pin the inspected revision. Local package and benchmark links refer to ignored ztemp files. TypeShift and Tinkerfont packages were verified against Mozilla’s SHA-256 metadata. The earlier [AFFO survey](maybe-new-features.md) supplied the starting list.

## Two designs worth prototyping

### 1. SwapFont 0.6.10 · Chrome

[Matching](<https://github.com/omshejul/font-swap/blob/70df32032ee3c03c494283629b03fe5646f022b6/extension/font-utils.js#L18-L24>) uses normalized equality on the first family and builds a fallback tail. [Collection](<https://github.com/omshejul/font-swap/blob/70df32032ee3c03c494283629b03fe5646f022b6/extension/content.js#L19-L66>) records direct text owners, including shadow trees, while temporarily releasing the previous swap. [Painting](<https://github.com/omshejul/font-swap/blob/70df32032ee3c03c494283629b03fe5646f022b6/extension/content.js#L126-L166>) does something more useful than assigning one marker per input family.

- It plans replacements for selected owners. For unselected records below changed ancestors it plans the original computed stack as a protective rule.
- It gives each distinct final family stack a token. Repeated protective stacks share a rule too. Shadow-root records use inline writes.
- It installs the next stylesheet with new tokens before switching the attributes and removing the old sheet. The [worker](<https://github.com/omshejul/font-swap/blob/70df32032ee3c03c494283629b03fe5646f022b6/extension/worker.js#L265-L274>) uses USER origin.

**For LC** retain the primary-family match. Share repeated protections as well as replacements. Keep AFFO’s existing fallback policy and aggressive-domain settings. SwapFont’s retained fallback tail and blanket USER origin would change AFFO behavior. Its 30,000-element cap and delayed refresh of the whole scan also make it a poor fit for Bach’s section reveals. Its matching and painting ideas can be used separately.

### 2. Mojikae · Firefox and Chrome

[Scanner](<https://github.com/sakuyasann/Mojikae/blob/248ef3d3a6a834334925f4a86f73ada426722c84/lib/tab-scanner.ts#L53-L149>) temporarily disables the active flag and restores it after measurement. [Group CSS](<https://github.com/sakuyasann/Mojikae/blob/248ef3d3a6a834334925f4a86f73ada426722c84/lib/tab-injector.ts#L47-L52>) requires both a root flag and an element group. [Preparation](<https://github.com/sakuyasann/Mojikae/blob/248ef3d3a6a834334925f4a86f73ada426722c84/lib/tab-injector.ts#L90-L152>) removes previous tags, then associates raw computed stacks with groups. [Commit](<https://github.com/sakuyasann/Mojikae/blob/248ef3d3a6a834334925f4a86f73ada426722c84/lib/tab-injector.ts#L300-L327>) inserts font resources and overrides before activation. See also the [Firefox listing](https://addons.mozilla.org/en-US/firefox/addon/mojikae/).

**For LC** separate measurement from activation. A root switch could simplify temporary disable and reset for shared declarations. Mojikae groups by normalized full stack. LC must keep matching the first family even if fallback lists differ. A global off switch can still trigger broad style recalculation. Leaving it off between frames risks flashes and scroll movement. Prefer retained original data for normal edits and preserve scoped updates.

## Other implementations reviewed

| Project | What the source does | Implication for LC |
|---|---|---|
| [FontMapper](<https://github.com/Jubstaaa/font-mapper/blob/f2a9ef2b2d6196fdbfcff2fa9c8f402dd010bba2/src/content/element-override.ts#L45-L82>) | Plans reads before inline writes, keeps original values in a WeakMap and tracks applied elements. Its [matcher](<https://github.com/Jubstaaa/font-mapper/blob/f2a9ef2b2d6196fdbfcff2fa9c8f402dd010bba2/src/content/font-chain.ts#L10-L21>) accepts the first mapped entry anywhere in a stack. Its [observer](<https://github.com/Jubstaaa/font-mapper/blob/f2a9ef2b2d6196fdbfcff2fa9c8f402dd010bba2/src/content/observers.ts#L30-L73>) batches added subtrees for idle work. | Useful ownership model. A mapping for a fallback alone must leave LC text unchanged. |
| [TypeShift 1.0.0](https://addons.mozilla.org/en-US/firefox/addon/typeshift-font-inspector/) · [package code](../../ztemp/lc-survey/typeshift-font-inspector/content/swapper.js#L103) | Combines local aliasing, inline-style selectors and DOM tags. Lines 180–221 test substrings of computed stacks and schedule a new tag scan after child changes. | Shows marker-based CSS in Firefox. Substring tests could match Arial Black for Arial. |
| [Tinkerfont 1.1.0](https://addons.mozilla.org/en-US/firefox/addon/tinkerfont/) · [package code](../../ztemp/lc-survey/tinkerfont/content.js#L175) | Compares normalized primary names, applies inline important properties and records rule IDs. Examines at most 3,000 unmarked elements per pass. | A marker may only track ownership. Hard caps can leave late content untreated. |
| [pfzim Font Replacer](<https://github.com/pfzim/font-replacer/blob/027838e6e2aa62b552b7cc86c8c8da94568b6616/content.js#L298-L355>) | Changes accessible stylesheet rules and CSS custom properties in place. [Separate options](<https://github.com/pfzim/font-replacer/blob/027838e6e2aa62b552b7cc86c8c8da94568b6616/content.js#L102-L134>) enable a computed-style pass and observers. | One declaration can affect thousands of elements. Unreadable sheets, unrelated uses of variables, exclusions and restoration make this risky as LC’s primary mechanism. |
| [negset Font Swap](<https://github.com/negset/FontSwap/blob/25d219b4ab0fa0fac1845226b2609ea194f073e7/script.js#L1-L21>) | Defines the original name with local replacement faces per weight and style. | Avoids per-element work for substitution. Aliases affect the family wherever the browser resolves it, including fallbacks. |
| [jjhidalgar FontReplacerExtension](<https://github.com/jjhidalgar/FontReplacerExtension/blob/735ab7209453cc8fa4b734d44146b5e2db6f0eba/js/functions.js#L64-L77>) | Defines regular and bold faces under the old name using local names or URLs. | Remote aliasing is possible. LC would still need to manage distinct faces, exclusions, axes and source discovery. |
| [Replace with Noto 1.1.10](https://addons.mozilla.org/en-US/firefox/addon/replace-with-noto/) · [archived CSS](../../ztemp/replace-with-noto/source/css/replacefont-extension-regular.css) | Uses local and bundled subset sources under specific family names. | Useful for a fixed substitution list. The same scope restrictions apply. |

## Implications for AFFO

[LC’s current write loop](../../src/content-line-change.js#L683) includes protective overrides. In all five saved [Round 7](../../ztemp/round7/REPORT.md) LC openings the [probe](../../ztemp/round7/results.json) counted 1,058 painted entry writes during the opening window and 820 Charis targets in the section. Those counters have different scopes. The difference cannot be attributed solely to guards. In the font-only case, switching from one style write to one attribute write still touches each marked element.

**Proposed experiment** keep the existing Android scheduler, first-paragraph priority, independent classification, original family inventory and restore logic as the control. Start with font-family alone. Use stable IDs for source rules, with separate shared IDs for repeated protective declarations. Two independently editable rules targeting Charis must remain independent when one later changes. Preserve per-element scale and rare overrides where needed. Check stylesheet priority against the existing per-domain policy.

Measure first and last paragraph, frame gaps, scroll movement, marker and property writes, and live target edits separately. Exercise different fallback stacks with one primary, fallback-only matches, Arial versus Arial Black, Arial → Georgia alongside Georgia → Roboto, nested protected text, mixed font sizes, icons, hidden edits and reset. A successful variant must preserve source counts and page-owned styles. No benchmark of another extension or prototype was performed.

