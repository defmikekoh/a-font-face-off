# A Font Face-off Data Structures Documentation

This document outlines the key data structures used in the A Font Face-off browser extension for font management and persistence.

## Ephemeral performance state

These performance structures live only in their owning document and are never stored or synced:

- `popup.js`: `pendingSliderEffects` is a `Map<position, { mode, frame }>` containing one animation-frame ID per panel awaiting preview/button updates. Inputs start storage writes immediately; this map never holds deferred persistence. Commit flushes a panel, mode changes cancel all entries, and popup teardown releases the map.

- In `content.js`, `deferredTmiRoots` is a document-local `WeakSet<Element>` of hidden containers and closed disclosures skipped by TMI. A reveal consumes the entry and queues a scoped scan. Disconnecting the shared observer clears the set. The boolean `waitedForMinervaSections` limits mobile Wikipedia setup to one pause per document. `minervaWaitUntil` holds the deadline shared with the insertion queue, or zero outside setup.
- `content.js`: `dynamicMutationJob` is `null` or `{ roots: Set<Element>, cancel: Function|null, promise: Promise|null }`. It owns queued mutation roots and the cancellation/completion of one serial, chunked scan pipeline.
- `content.js`: `lazyGoogleSubsetObservers` maps font names to `{ check: Function, timeoutId: number|null }`. Each callback owns its remaining subset URLs. `sharedLazySubsetObserver`, `sharedLazySubsetTimer`, and `pendingLazySubsetRoots: Set<Node>` share mutation collection and a bounded changed-text scan across fonts. Removing the final font cancels the timer, disconnects the observer, and releases pending DOM references.
- `content.js`: `sharedInlinePollingStartedAt` records the monitoring lifecycle start so hidden-tab pauses do not restart its fast phase. `inlinePollingVisibilityHookInstalled` deduplicates the pause listener. Periodic timer IDs are cleared while hidden; the separate cleanup deadline remains in force.
- `font-picker.js`: `renderedSections` contains `{ title, items: [{ node, name, searchName }], letter }` DOM references. A `catalogKey` signature invalidates it when the font lists or favorite names change; `lastQuery` skips repeated filters. Only matching rows are mounted. Detached rows stay cached until catalog replacement or popup teardown.
- `content.js`: Body Contact and TMI share `inlineConfigs[fontType].protection`: `normalEntries`, `boldProps`, `boldEntries`, `normalRecords`, and `boldRecords`, derived once per config. A record is `{ prop, value, canonical, priority, customProp, attribute }`. The config's `comparison` references normal/bold records and adds `fontName`, an optional color record, and optional scale metadata `{ factor, scaledAttr, originalAttr, selector }`. Body Contact selects bold records by tag name. TMI reads element boldness per batch to handle reused page nodes. The X Body traversal uses a chunk-local `WeakMap<Element, boolean>` of branch exclusions and a list of pending percentage-size targets. Neither survives the job.
- `content.js`: `inlineWorkQueue` holds `{ iterator, cfg, fontType, batch, resolve, reject }` jobs and `pendingInlineWorkChunk` owns their next task/event continuation. A lazily created `inlineWorkChannel` (`MessageChannel`) posts task continuations, alternating with animation frames on visible pages to avoid nested timer delays without starving rendering. Hidden pages use message tasks, including a visibility-change wakeup for a suspended frame. `inlineWorkChunkSequence` rejects an old posted message after the popup bridge has already advanced that chunk. Single-owner jobs must still own `inlineConfigs[fontType]`; composite jobs check each group's config independently. `pendingTmiProtectionBatch` holds `{ groups, headingRoots: Set<Element>, promise }` until reading begins. Groups supply `{ cfg, fontType, elements|roots, repairOnly }` and gain transient `selector`, `discoveredElements`, `targets`, `boldness`, `candidates`, `applied`, and `scaleVerification` fields. Batch-local config state deduplicates queued/checked elements; shared `scaleVerification` holds `{ checked: WeakSet<Element>, repairs: Set<Element>, full: boolean }` and is discarded after recovery. A config's temporary `application` promise coordinates Apply completion and anchor restoration. `inlineRecoveryPromise` coalesces recovery calls, while `inlineRecoveryFullRequested` preserves a full-recovery request arriving during a polling pass. `inlineCssValues` caches at most 256 CSSOM-serialized property/value pairs using a detached parser; none of this state is persisted or synced.

## Storage Systems

The extension uses `browser.storage.local` for configuration, sync metadata, favorites, and UI state. WOFF2 font binaries for FontFace-only domains are cached separately in IndexedDB to avoid serializing large byte arrays through extension storage.

### Binary font messages

`affoFetch` binary replies use `{ ok: true, binary: true, data: "<base64>", encoding: "base64", cached: boolean }` on both engines. Chromium JSON messaging cannot carry ArrayBuffers. `AFFOMessaging` encodes at the background message boundary and decodes before creating a FontFace in content scripts. The background runtime and IndexedDB continue to use native ArrayBuffers; no cache schema changes are needed.

### MV3 session CSS tracking

In both Firefox and Chromium MV3 builds, `browser.storage.session` stores `affoSrouletteInsertedCss:<tabId>` objects, mapping configured TMI targets (`serif`, `sans`, `mono`) to the exact inserted CSS strings. This allows removal of both author- and user-origin styles after an event-page or service-worker restart. Updates are serialized per tab, and entries are removed when cleared or when the tab closes. This bookkeeping is not synced and expires with the browser session. The in-memory map is a cache of the session data.

### Domain Storage (`affoApplyMap`)
**Purpose**: Stores fonts and Sroulette intent applied to specific domains across all modes (Body Contact, Third Man In)
**Key**: `affoApplyMap`

Keys are exact hostnames or hostname + directory, e.g. `foodomain.com`,
`foodomain.com/wiki/`, and `foodomain.com/jira/`. Directory keys are configured
in Settings → Path-specific Font Settings and normalized to a trailing slash.
Matching uses the longest directory prefix on the same hostname, with segment
boundaries: `/wiki` and `/wiki/page` match `/wiki/`, but `/wikipedia` does not.
Paths are case-sensitive; query strings and fragments are ignored. As with existing
hostname keys, schemes and ports do not distinguish saved settings.
If no directory matches, the hostname entry applies. Entries replace the whole
scope; individual font targets are not merged with parent settings.

New directory entries copy the currently inherited entry, including Sroulette
intent. Reset keeps an empty `{}` directory entry, which explicitly applies no
saved fonts. Removing the directory in Settings deletes its entry and restores
parent/domain inheritance. Existing hostname entries need no migration. These
directory keys use the existing per-key sync metadata and tombstones.

Popup/Quick Pick CSS tracking uses session-only keys `affoPageCss:<tabId>` in
`browser.storage.session`, each holding an array of exact USER-origin CSS strings.
They survive background restarts, are removed on directory transitions/tab close,
and are excluded from local-storage exports and cloud sync.

```javascript
{
  "example.com": {
    "body": {
      "fontName": "Roboto"
    }
  },
  "news.example.com": {
    "sroulette": {
      "body": { "pool": "serif" },
      "serif": { "pool": "serif" },
      "sans": { "pool": "sans" },
      "mono": { "pool": "serif" }
    }
  }
}
```

`sroulette` stores synced intent only. It does not store the random font chosen for a page load; each device resolves `pool: "serif"` or `pool: "sans"` against its current Substack Roulette pools and favorites at render time. The target key (`body`/`serif`/`sans`/`mono`) is the page target, and `pool` is the Substack Roulette source pool to sample. Explicit domain intent may apply either existing pool to the `mono` target, including on Substack. A saved `sroulette` intent counts as a domain font entry, so native Substack Roulette's automatic serif/sans, beige, and dimming path is used only for domains without saved font settings.

### Domain Merge Metadata (`affoApplyMapMeta`)
**Purpose**: Tracks per-origin sync timestamps and tombstones for bidirectional per-domain merge
**Key**: `affoApplyMapMeta`

```javascript
{
  "version": 1,
  "byOrigin": {
    "example.com": {
      "modified": 1700000000000
    },
    "news.example.com": {
      "modified": 1700001000000,
      "deletedAt": 1700001000000
    }
  }
}
```

### UI State Storage (`affoUIState`)
**Purpose**: Stores current UI state and font selections
**Key**: `affoUIState`

On Firefox Android each open editor keeps its own comparison in memory.
The background serializes edits to one mode at a time, preserving the other
modes in storage. New editors start with the last edited Face-off pair.
Restoring a comparison or switching tabs does not publish a new pair.

**Unset state (no fonts configured):**
```javascript
{
  "body-contact": {},
  "faceoff": {},
  "third-man-in": {}
}
```

**Font configured with active controls:**
```javascript
{
  "body-contact": {},
  "faceoff": {
    "topFont": {
      "fontName": "ABeeZee",
      "fontSize": 16,
      "fontStyle": "italic",
      "variableAxes": {}
    }
  },
  "third-man-in": {
    "serifFont": {
      "fontName": "Merriweather",
      "fontWeight": 400
    }
  }
}
```

### Other Storage Keys

| Key | Purpose | Example Value |
|-----|---------|---------------|
| `affoCurrentMode` | Current view mode persistence | `"third-man-in"` |
| `affoCurrentView` | Currently visible popup mode; also controls desktop toolbar availability for Face-off | `"faceoff"` |
| `affoFaceoffPageFontDraft` | One-shot page-font config waiting to open in Face-off top; removed by popup startup and never synced | `{ createdAt, sourceTabId, sourceUrl, config: { fontName, variableAxes, fontFaceRule }, fontDefinition: { axes, defaults, ranges, instances? } }` |
| `affoKnownSerif` | User-defined serif font families | `["PT Serif", "Times New Roman"]` |
| `affoKnownSans` | User-defined sans-serif font families | `["Inter", "Arial"]` |
| `affoFontFaceOnlyDomains` | Domains requiring FontFace-only loading; absent-setting default shown | `["x.com"]` |
| `affoFontFaceOnlyDomainsMeta` | Per-origin sync metadata for FontFace-only domains | `{ version: 1, byOrigin: { "x.com": { modified: 1700000000000 } } }` |
| `affoInlineApplyDomains` | Domains opting into inline style application; absent-setting default shown | `[]` |
| `affoInlineApplyDomainsMeta` | Per-origin sync metadata for inline-apply domains | `{ version: 1, byOrigin: { "x.com": { modified: 1700000000000 } } }` |
| `affoFavorites` | User's favorite font configurations | `[{fontName: "Inter", fontSize: 16}]` |
| `affoFavoritesOrder` | Order of favorite configurations | `[0, 2, 1]` |
| `affoFontCacheLastMaintenance` | Local timestamp of the last background IndexedDB expiry scan; throttles maintenance to once per 24 hours and is not synced | `1700000000000` |
| `gfMetadataCache` | Cached Google Fonts metadata (from remote/local fetch) | `{ familyMetadataList: [...] }` |
| `gfMetadataTimestamp` | Timestamp for metadata cache age checks | `1699999999999` |
| `gfFamilyListCache` | Cached Google Fonts family names for popup picker hydration without loading full axis metadata | `["Inter", "Roboto"]` |
| `gfFamilyListTimestamp` | Timestamp for family-list cache age checks | `1699999999999` |
| `affoCustomFontAxes` | Manual slider overrides for custom and local fonts, synced as `custom-font-axes.json` | `{"Example": [{"tag":"wght","min":100,"max":900,"defaultValue":400}]}` |
| `affoLocalFontMetadata` | Device-only map of selected local families to parsed metadata | `{ "Example": { axes, defaults, ranges, instances? } }` |
| `affoLocalFonts` | User-managed local desktop font family names | `["Iowan Old Style", "Aptos"]` |
| `affoCustomFontsCss` | Custom font @font-face CSS override | `"@font-face { ... }"` |
| `affoApplyAfterParsingDomains` | Exact hostnames that delay content initialization until HTML parsing finishes. Unset/empty: early startup everywhere. Wait For It wins on overlap. Reload required. | `[]` |
| `affoApplyAfterParsingDomainsMeta` | Per-origin sync metadata for Apply After Parsing domains | `{ version: 1, byOrigin: { "www.tomsguide.com": { modified: 1700000000000 } } }` |
| `affoWaitForItDomains` | Domains that use "Wait For It" delayed apply mode | `["example.com"]` |
| `affoWaitForItDomainsMeta` | Per-origin sync metadata for Wait For It domains | `{ version: 1, byOrigin: { "example.com": { modified: 1700000000000 } } }` |
| `affoIgnoreCommentsDomains` | Domains where AFFO skips comment threads | `["example.com"]` |
| `affoIgnoreCommentsDomainsMeta` | Per-origin sync metadata for Ignore Comments domains | `{ version: 1, byOrigin: { "example.com": { modified: 1700000000000 } } }` |
| `affoBlockJavaScriptDomains` | Domains and subdomains whose top-level HTML responses receive `Content-Security-Policy: script-src 'none'`; absent-setting default is `example.com` | `["example.com"]` |
| `affoBlockJavaScriptDomainsMeta` | Per-origin sync metadata for Block JavaScript domains | `{ version: 1, byOrigin: { "example.com": { modified: 1700000000000 } } }` |
| `affoDetectionSkipFonts` | Leading family names ignored by Line Change and WhatFont, one per line in Options, case-insensitive | `[]` |
| `affoPreservedFonts` | Font families never replaced (icon fonts) | `["Font Awesome 5 Free", "Material Icons", "bootstrap-icons"]` |
| `affoSubstackRoulette` | Substack roulette master toggle | `true` (default) |
| `affoSubstackRouletteSerif` | Favorite names checked for roulette serif pool | `["Spectral", "Lora"]` |
| `affoSubstackRouletteSans` | Favorite names checked for roulette sans pool | `["Inter", "Source Sans 3"]` |
| `affoSubstackRouletteLineChangeEnabled` | Use global font-specific Line Change rules instead of native Substack serif/sans sampling | `true` (default) |
| `affoSubstackRouletteLineChangeRules` | Source/replacement font pairs applied by the Substack Line Change mode | `[{ source: "Spectral", target: "Sroulette Serif" }, { source: "Roboto Slab", target: "Sroulette Serif" }, { source: "SF Pro Display", target: "Sroulette Sans" }]` |
| `affoSubstackRouletteBeigeDisabledDomains` | Domains where Substack Roulette keeps original backgrounds instead of applying the default beige layer | `["example.substack.com"]` |
| `affoSubstackRouletteBeigeDisabledDomainsMeta` | Per-origin sync metadata for Substack Roulette beige disabled domains | `{ version: 1, byOrigin: { "example.substack.com": { modified: 1700000000000 } } }` |
| `affoSyncBackend` | Active sync backend | `"gdrive"` or `"webdav"` |
| `affoSyncMeta` | Local sync metadata, destination identity, remote revisions, and whole-file content baselines | `{ remoteScope: '["gdrive","app-folder"]', lastSync: 1700000000000, items: { "domains.json": { modified: 1700000000000, remoteRev: "app-folder:domains.json:v3" } } }` |
| `affoGDriveAuthStatus` | Local-only Google Drive auth recovery state used when refresh-token renewal fails. Preserves backend selection while prompting reconnect. Not synced. | `{ state: "reconnect_required", reason: "invalid_grant", detail: "Token has been expired or revoked.", errorSubtype: "", updatedAt: 1700000000000, message: "Google Drive authorization expired (Token has been expired or revoked.). Reconnect Google Drive." }` |
| `affoGDriveFolderSuffix` | Optional Google Drive sync folder suffix | `"dev"` creates remote folder `A Font Face-off dev` |
| `affoWebDavFolderSuffix` | Optional WebDAV sync folder suffix, independent from Google Drive | `"Chrome"` creates remote folder `A Font Face-off Chrome` |
| `affoApplyMapMeta` | Per-origin domain merge metadata for sync | `{ version: 1, byOrigin: { "example.com": { modified: 1700000000000 } } }` |
| `affoWebDavConfig` | WebDAV connection config | `{ serverUrl: "...", anonymous: false, username: "...", password: "..." }` |

### Font Binary Cache

Google/custom WOFF2 files fetched by `background-font-runtime.js` for FontFace-only domains are stored in IndexedDB database `affo-font-cache`, object store `fonts`, keyed by URL:

```javascript
{
  url: "https://fonts.gstatic.com/s/...",
  data: ArrayBuffer,
  timestamp: 1700000000000,
  size: 18364
}
```

Database version 2 adds a `metadata` store keyed by URL. Each font has a
`{ url, size, timestamp }` record. The empty string key holds the total byte
count in `size` and has no timestamp, so it stays outside the timestamp
index. A version 1 upgrade reads each existing font once to populate these
records. Writes, eviction, expiry and clearing update both stores in one
transaction. Normal writes read only the total and affected URL metadata.
Over-budget batches walk metadata newest first and keep entries that fit.

The cache keeps the existing 1-year TTL and 80MB cap. Expiry maintenance is deferred after startup, throttled by `affoFontCacheLastMaintenance`, and uses the metadata store's `timestamp` index. The legacy `browser.storage.local.affoFontCache` byte-array cache is no longer used and is removed by cache startup/clear paths.

### Cloud Sync Metadata (`affoSyncMeta`)
**Purpose**: Tracks per-item change timestamps for bidirectional cloud sync (Google Drive or WebDAV). Each synced item is a single file in the remote folder.
**Key**: `affoSyncMeta`

```javascript
{
  "remoteScope": "[\"gdrive\",\"app-folder\"]",
  "lastSync": 1700000000000,
  "items": {
    "domains.json": {
      "modified": 1700000000000,
      "remoteRev": "app-folder:domains.json:v3"  // GDrive example (WebDAV uses webdav-etag:<strong-etag> when available)
    },
    "favorites.json": {
      "modified": 1700002000000,
      "remoteRev": "app-folder:favorites.json:v5"
    }
  }
}
```

- `favoritesBaseline` (optional, local-only) holds the sanitized WebDAV favorites map and order under `affoFavorites` and `affoFavoritesOrder`. It records the common ancestor for three-way merges. An existing installation can reconstruct it when the local payload matches the acknowledged hash at the same manifest timestamp.
- `lastError` (optional, local-only) holds `{ at, message }` for the most recent failed sync. The timestamp is in milliseconds and the diagnostic is limited to 1,500 characters. A successful sync retains the previous diagnostic. Resetting the destination clears it and the favorites baseline.
- `remoteScope` (local-only): JSON-encoded destination identity: `["gdrive", folderId]` or `["webdav", folderUrl, username]` (empty username for anonymous access). Never includes a password. A destination change clears revision/content baselines and `lastSync`, while preserving local modification timestamps and settings. Legacy metadata without a scope is adopted on the first run; revisions from the other provider are discarded.
- `modified`: last known write time for the item. Whole-file local edits advance this monotonically, including multiple edits within the same millisecond.
- `remoteRev` (optional): backend-specific revision fingerprint used for optimistic concurrency checks before overwriting remote files (`<fileId>:v<version>` for Google Drive, `webdav-etag:<strong-etag>` for WebDAV when the server provides a quoted strong ETag; weak `W/` validators are not stored)
- `remoteHash` (optional, local-only): `sha256:<64 lowercase hex digits>` for the remote whole-file contents last applied, successfully uploaded, or read as the baseline for an initial upload. JSON objects are recursively key-sorted before hashing; array order and CSS text remain significant. `"missing"` records an observed absent remote file. This allows WebDAV to recover an ETag change only when the remote contents still match the baseline or the desired upload. It also prevents a failed first upload from treating a competing file creation as a fresh unguarded upload on retry. These hashes and the destination identity are not written to the remote manifest.
- An acknowledged remote revision and hash advance together even when a concurrent local edit has a newer `modified` timestamp. Failed uploads never acknowledge the attempted payload; skipped incoming writes never acknowledge data that was not applied.

### Cloud Sync Remote File Mapping

| Remote File | Storage Key | Content |
|---|---|---|
| `sync-manifest.json` | — | Bidirectional merge timestamps |
| `domains.json` | `affoApplyMap` | All domain font configs and per-domain Sroulette intent |
| `domains-meta.json` | `affoApplyMapMeta` | Per-origin modified/deleted timestamps for domain merge |
| `favorites.json` | `affoFavorites` + `affoFavoritesOrder` | Saved favorites |
| `custom-fonts.css` | `affoCustomFontsCss` | Custom @font-face rules |
| `known-serif.json` | `affoKnownSerif` | User serif classification |
| `known-sans.json` | `affoKnownSans` | User sans classification |
| `fontface-only-domains.json` | `affoFontFaceOnlyDomains` | FontFace-only domain list |
| `fontface-only-domains-meta.json` | `affoFontFaceOnlyDomainsMeta` | Per-origin merge metadata for FontFace-only domain list |
| `inline-apply-domains.json` | `affoInlineApplyDomains` | Inline apply domain list |
| `inline-apply-domains-meta.json` | `affoInlineApplyDomainsMeta` | Per-origin merge metadata for inline apply domain list |
| `apply-after-parsing-domains.json` | `affoApplyAfterParsingDomains` | Apply After Parsing domain list |
| `apply-after-parsing-domains-meta.json` | `affoApplyAfterParsingDomainsMeta` | Per-origin merge metadata for Apply After Parsing domain list |
| `waitforit-domains.json` | `affoWaitForItDomains` | Wait For It domain list |
| `waitforit-domains-meta.json` | `affoWaitForItDomainsMeta` | Per-origin merge metadata for Wait For It domain list |
| `ignore-comments-domains.json` | `affoIgnoreCommentsDomains` | Ignore Comments domain list |
| `ignore-comments-domains-meta.json` | `affoIgnoreCommentsDomainsMeta` | Per-origin merge metadata for Ignore Comments domain list |
| `block-javascript-domains.json` | `affoBlockJavaScriptDomains` | Block JavaScript domain list |
| `block-javascript-domains-meta.json` | `affoBlockJavaScriptDomainsMeta` | Per-origin merge metadata for Block JavaScript domain list |
| `substack-beige-disabled-domains.json` | `affoSubstackRouletteBeigeDisabledDomains` | Substack Roulette beige disabled domain list |
| `substack-beige-disabled-domains-meta.json` | `affoSubstackRouletteBeigeDisabledDomainsMeta` | Per-origin merge metadata for Substack Roulette beige disabled domain list |
| `detection-skip-fonts.json` | `affoDetectionSkipFonts` | Manual font detection exclusions |
| `preserved-fonts.json` | `affoPreservedFonts` | Icon font families never replaced |
| `substack-roulette.json` | `affoSubstackRoulette` + `affoSubstackRouletteSerif` + `affoSubstackRouletteSans` + `affoSubstackRouletteLineChangeEnabled` + `affoSubstackRouletteLineChangeRules` | Roulette toggle and pools, optional font-specific Line Change rules, beige preference, and legacy brightness behavior. |

See `docs/architecture/SYNC.md` for backend interface details and sync algorithm.

## Mode Types

### View Modes
- `'body-contact'`: Single font application to body text
- `'faceoff'`: Split-screen font comparison (top/bottom)
- `'third-man-in'`: Three-panel font system (serif/sans/mono)

### Font Positions
- `'body'`: Body mode font
- `'top'`/`'bottom'`: Face-off mode fonts
- `'serif'`/`'sans'`/`'mono'`: Third Man In mode fonts

## Configuration Objects

### Font Configuration Structure ("No Key" Architecture)
Only store properties with actual values — no null, undefined, or string placeholders like 'default'.

- **Primitive properties** (fontSize, fontSizeScale, fontColor, etc.): Only stored when set (omitted when unset)
- **Font size properties**: `fontSize` stores absolute px sizing; `fontSizeScale` stores percent-based scaling from each matched element's original computed size. They are mutually exclusive.
- **Nested objects** (variableAxes): Always present as empty `{}` even when no axes are active
- **Rationale**: Eliminates defensive `|| {}` checks while keeping storage minimal for primitives

**Unset State:**
```javascript
undefined  // No font configured (not null or empty object)
```

**Font Selected with Settings:**
```javascript
{
  "fontName": "Comic Neue",           // Font family name (always present)
  "fontSize": 16,                     // Absolute font size in px (only if set)
  "fontSizeScale": 112,               // Percent-based size scaling (only if set; mutually exclusive with fontSize)
  "lineHeight": 1.5,                  // Line height (only if set)
  "letterSpacing": 0.05,             // Letter spacing in em (only if set; 0 is valid)
  "fontWeight": 400,                  // Requested CSS weight (only if set; independent of wght)
  "fontOpticalSizing": "auto",        // Explicit "auto" or "none". Omit for Default.
  "fontStyle": "italic",              // Static style (only if set; "normal" is omitted)
  "fontColor": "#333333",             // Font color (only if set, NOT 'default')
  "fontSource": "local",              // Only for user-managed local desktop fonts
  "variableAxes": {                   // ALWAYS present (even if empty {})
    "wght": 400,                      // Explicit rendered-weight axis override (only if activated)
    "slnt": -10,                      // OpenType angle; CSS oblique uses the opposite sign
    "ital": 0                         // Explicit italic-axis override; 0 is preserved independently of fontStyle
  }
}
```

**Font Selected with No Settings:**
```javascript
{
  "fontName": "Comic Neue",           // Font family name only
  "variableAxes": {}                  // Always present (even when empty)
}
```

**What NEVER gets stored:**
- String `'default'` for color (omit the property instead)
- String `'null'` or `'undefined'` (never use these strings)
- Explicit `null` or `undefined` values for primitives
- Empty arrays `[]` (N/A in current schema)

### Domain Storage Structure
Domain storage uses the same "no key" format as UI state. Both use identical object structures, enabling direct comparison via `configsEqual()`.

Derived Google Fonts css2 URLs are not stored. `font-url-utils.js` derives them from `fontName` + `gfMetadataCache` at runtime; popup/content/toolbar ask background for resolution and keep only page/background-process memory memoization.

Local desktop font configs include `fontSource: "local"` so popup/content/toolbar skip Google Fonts CSS resolution and apply the family name directly. If `affoCustomFontsCss` defines `@font-face` for the same family, that custom CSS definition takes precedence over the local marker.

On Firefox Android the draft key is `affoFaceoffPageFontDraft:<sourceTabId>`.
The paired editor consumes it on startup or return to the tab. Closing the source
clears an unconsumed draft.

Page fonts sent from a pinned WhatFont card use temporary `affoFaceoffPageFontDraft` storage only as a handoff between the content script, background, and popup. The popup removes the draft immediately, loads it into Face-off top, and skips that top panel when saving `affoUIState`. Its Apply and Save Favorite actions stay disabled while the temporary font is selected.

## Custom Font Definitions

Custom fonts are defined in the Custom Font CSS editor and the packaged `sil-fonts.css`. All detected `font-family` values are treated as pinned custom fonts.

### Storage override (optional)

If present, `affoCustomFontsCss` in `browser.storage.local` overrides the packaged `custom-fonts-starter.css` contents.

### CUSTOM_FONTS

Pinned custom font family names, parsed from the effective CSS (override or packaged file).

```javascript
[
  "Apercu Pro",
  "GuardianTextEgyptian",
  "National",
  "BBC Reith Serif",
  "Graphik Trial",
  "FK Roman Standard Trial",
  "TiemposText"
]
```

### LOCAL_FONTS

User-managed local desktop font family names from `affoLocalFonts`. These appear separately in the picker. Users can type names or add selected scan results. Scanning starts only from Settings. The local metadata map is pruned when the family list is saved.

```javascript
[
  "Iowan Old Style",
  "Aptos",
  "Helvetica Neue"
]
```

### fontDefinitions (popup.js)

Map of custom and local family names to definitions. Missing or empty `affoCustomFontAxes` means there are no manual overrides. The popup merges valid overrides by exact family name and case-sensitive tag for both sources. Missing tags, named instances and their coordinates come from detection. The manual JSON does not store the selected slider values.

In Settings → Custom CSS → Custom Font Axis Overrides, reading a file stages its metadata for a saved local family. Save stores that metadata in `affoLocalFontMetadata` on this device and the edited overrides in `affoCustomFontAxes`. The file itself stays in memory. Clearing overrides writes `{}` and leaves both the local metadata and the derived web catalog intact.

For custom web fonts, the popup requests axes on selection. The background returns `{ axes, defaults, ranges, instances? }` across all faces. Each instance contains `{ name, coordinates, fontStyle? }`, where `coordinates` maps axis tags to numbers and `fontStyle` may be `"italic"`. The preferred face supplies defaults. Manual entries override detected ranges and defaults for matching tags. The popup adds slider steps and keeps the result in memory. Local families have `fontSource: "local"` in place of `fontFaceRule`.

```javascript
{
  "Example": {
    "axes": ["wght"],
    "defaults": { "wght": 400 },
    "ranges": { "wght": [100, 900] },
    "steps": { "wght": 1 },
    "instances": [{ "name": "Bold", "coordinates": { "wght": 700 } }],
    "fontFaceRule": "@font-face { ... }"
  }
}
```

### Derived family catalog

The background owns the local IndexedDB database `affo-family-catalog`. Its
`catalog` object store contains three kinds of records.

| Key | Value |
| --- | --- |
| `index` | Catalog schema, extension version and ordered `entries`. Each entry has a family name, SHA-256 rule hash and file count. Optional `tags` hold discovered axes. An empty array identifies a verified static family. The `bundled` flag marks packaged results. A dirty flag marks an interrupted refresh. |
| `rule:<name>` | All effective CSS rules for one family in source order. |
| `axes:<name>` | Completed discovery results before manual overrides, including named instances when available. |

The Settings comparison uses `affoCatalogFamily` with `metadataOnly: true` to read a saved axis record without retrieving CSS, fetching fonts or starting discovery. The response contains only `metadata`, which is null for an unchecked family. A verified static family has an empty axis list.

The first lookup builds a missing, dirty or outdated catalog. Changes to
`affoCustomFontsCss` trigger a refresh. Unchanged families keep their discovery
results. Changed and removed families lose their cached axes in the same
transaction as the rule update. A late discovery must match the current hash.
Schema 2 invalidates older descriptor-only results for embedded fonts.

Settings sends `affoScanCustomFonts` with pending family names over an
`affo-inspection` port. Progress messages contain `{ file: true }` or
`{ fontName, incomplete }`. Incomplete families include a transient `failures`
array with the face weight and style, a short reason, and either a remote
URL without credentials or an embedded font marker. Diagnostics are never
saved with the axis metadata. Settings sends `affoStopCustomFontScan` on the
same port and waits for the last batch to commit before refreshing the
comparison. The background batches up to eight completed
`{ name, hash, metadata }` records per IndexedDB transaction. It rechecks
hashes, writes matching axis records and updates the index once. Completion
or disconnect flushes the remaining verified records. Individual family
selection still saves immediately.

Clearing the font cache removes user discovery results and preserves packaged
results. An upstream change at the same URL requires clearing the cache for
a user font or regenerating packaged metadata for a bundled font.

Import, export and sync continue to use the original CSS. The catalog consumes
additional local disk space. Neither domain nor persisted popup settings need
a copy of the rules.

## Panel State Tracking

```javascript
const panelStates = {
  'faceoff': {
    top: false,      // Top panel open/closed
    bottom: false    // Bottom panel open/closed
  },
  'body-contact': {
    body: false      // Body panel open/closed
  },
  'third-man-in': {
    serif: false,    // Serif panel open/closed
    sans: false,     // Sans panel open/closed
    mono: false      // Mono panel open/closed
  }
};
```

## Example Domain Storage Data

### Body Mode Example
```javascript
// affoApplyMap
{
  "example.com": {
    "body": {
      "fontName": "Merriweather",
      "fontSize": 16
    }
  }
}
```

### Third Man In Mode Example
```javascript
// affoApplyMap
{
  "example.com": {
    "sans": {
      "fontName": "Noto Sans",
      "fontSize": 17
    },
    "serif": {
      "fontName": "Noto Serif",
      "fontSize": 18
    }
  }
}
```

### Multiple Domains Example
```javascript
// affoApplyMap
{
  "example.com": {
    "sans": {
      "fontName": "Noto Sans",
      "fontSize": 17
    }
  },
  "github.com": {
    "mono": {
      "fontName": "Fira Code",
      "variableAxes": {"wght": 400}
    }
  },
  "news.ycombinator.com": {
    "serif": {
      "fontName": "PT Serif"
    },
    "sans": {
      "fontName": "Inter",
      "fontSize": 15
    }
  }
}
```

## Body and TMI runtime styles

Each content script keeps a `panelStyles` WeakMap keyed by its panel style
nodes. Each value holds `{ sheet, config, rules }` with the live stylesheet,
the applied panel config and an ordered array of `{ selector, declarations }`
pairs. The rules reflect the latest CSSOM edits even when the node's text is
older. `fontSizeScaleConfigs` maps panel types with active percentage scaling
to their configs. Both structures live only in the document.

## Troubleshooting Storage Issues
If the extension behaves unexpectedly, clear stored data:
1. **UI State**: Clear `affoUIState` from browser.storage.local
2. **Domain Storage**: Clear `affoApplyMap` from browser.storage.local
3. **Mode Persistence**: Clear `affoCurrentMode` from browser.storage.local

### Line Change

The page's Line Change state includes `scope`, `rules` and `ruleSource`
(`saved`, `substack` or `none`). The popup edits only saved rules.
Automatic Substack rules and sampled fonts live in memory for the document.

A scope entry can contain `lineChange: [{ source: "Arial", target: { fontName: "Lora", letterSpacing: 0 } }]`. A target can also be a pool intent: `{ kind: "sroulette", pool: "serif" }` or `{ kind: "sroulette", pool: "sans" }`. Pool targets keep only the intent in storage; the page resolves a favorite from that pool at runtime.
Each source is the first eligible family of the page's computed font stack after
skipping specialized and manually excluded leading families. Prefixes and
fallbacks stay document-local. Source names are compared
case-insensitively before substitutions. Each target uses the existing domain font payload, including optional size or size scale,
weight, style, line height, spacing, color, local source, and variable axes.
Line Change uses the same hostname and longest-directory resolution as Body
Contact and TMI. Removing the last substitution preserves an empty directory
scope. Body Contact, TMI, and their Sroulette settings are exclusive with Line
Change. Highlight state belongs to the live document and is never stored.

Each document-local `pageFonts` family resource can hold a `lineKey` for its
latest pending or successful LC load. The key combines requested weight,
normal or italic style, local source status and FontFace-only mode.
For Body Contact and TMI readiness, the same resource can hold a transient
`variableFace` with `style`, original `weight` and shared `min` and `max`
weights. Its `readyKeys` set tracks readiness promises across panels for cleanup.

The live source index maps text-owning elements to `{ name, key, characters }`
for the original family, case-insensitive lookup and visible text coverage.
Preserved stacks include `preserved: true` to suppress highlighting even
when the same owner has several text nodes.
The document-local `closedSections` map holds arrays of original
`[owner, source]` pairs for reusable closed sections. These entries are
excluded from visible coverage until the section reopens. The `painted` map
stores either a `data-affo-lc` token string or a map of inline restoration
records per element. Scaled `font-size` records retain the unscaled computed
pixel value (`baseSize`) and the matching rule entry (`target`) for edits.
The document stylesheet maps normalized sources to
replacement tokens (`rN`) and paragraph line-box tokens (`bN`). Identical
inheritance protections share a guard token (`gN`) that can accompany a
replacement token. IDs are local to the sheet and survive value-only edits.
A `disclosureParents`
WeakSet identifies ancestors of observed reveals without retaining detached
nodes. Source and replacement maps are cleared when rules and highlights
are inactive. None of these indexes enters storage.

## Retired domain preferences

The extension ignores `affoAggressiveDomains` and `affoAggressiveDomainsMeta`. Existing local values and the remote files `aggressive-domains.json` and `aggressive-domains-meta.json` are left in place for older versions. Inline Apply remains a separate opt-in.
