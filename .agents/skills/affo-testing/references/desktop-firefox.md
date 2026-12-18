# Desktop Firefox

```bash
brew install geckodriver
geckodriver --version
npm install  # selenium-webdriver is a devDependency
```

For desktop Firefox tests, Firefox Developer Edition must be installed at `/Applications/Firefox Developer Edition.app`.
Before running desktop Firefox integration tests or the inspector, follow
[Firefox Developer Edition updates](#firefox-developer-edition-updates).
Check once per run and repeat if Selenium reports a pending update.

```bash
# Build XPI and run desktop Firefox integration tests
npm run test:integration

# Or build and run separately
npm run build:latest
node --test tests/integration-popup.itest.js

# Run only matching test names in one integration file
node --test --test-name-pattern='WhatFont' tests/integration-whatfont.itest.js
```

Node's test runner uses `--test-name-pattern` for name filtering; it does not
support Mocha's `--grep` option. `npm run test:integration` builds the XPI and
runs the complete integration glob, so for a focused run build first and invoke
`node --test --test-name-pattern='<pattern>' <file>` directly. Prefer filtering
within one file: some integration tests depend on popup or browser state set up
by earlier tests in that file, so skipping those prerequisites can create
misleading failures. Run the whole file when its tests share state.
The dependency notes are next to the suites: `integration-popup.itest.js` is
an ordered shared-popup workflow, while the quick-pick suite has a fresh-profile
baseline that must run before its storage-seeding cases. Read those notes before
using `--test-name-pattern` on either file.

## Firefox Selenium Architecture

### Key concepts

- **In-process extensions**: `extensions.webextensions.remote=false` runs extension code in the parent process so `contentWindow` is accessible for `Cu.Sandbox`
- **Chrome context**: `driver.setContext(firefox.Context.CHROME)` switches to browser chrome for toolbar/panel interaction; requires geckodriver's `--allow-system-access` server flag. Do not pass Firefox's former `-remote-allow-system-access` argument through `moz:firefoxOptions`; current Firefox rejects it when set via capabilities.
- **Fresh temp profiles (desktop only)**: Each desktop test run creates a new profile via `fs.mkdtempSync`, avoiding conflicts with existing Firefox sessions. This isolation does not apply to Firefox Android/Fenix.
- **No UUID discovery needed for standard desktop popup tests**: Click the real toolbar button instead of finding a `moz-extension://` URL. Pin an Android add-on UUID only when deterministic extension-tab origins or blob URLs help an assertion.

### Toolbar button IDs

Firefox creates two elements per extension button:
- **Widget**: `a-font-face-off_example_com-browser-action` (toolbaritem wrapper, used with `CustomizableUI.addWidgetToArea`)
- **Button**: `a-font-face-off_example_com-BAP` (actual clickable toolbarbutton that opens the popup)

### Helper module (`tests/selenium-helper.js`)

```js
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

// setup()    → { driver, profileDir } — launches Firefox, installs XPI, navigates to test page
// teardown() → quits browser, removes temp profile
// openPopup()  → clicks toolbar button, waits for popup to load
// closePopup() → hides the popup panel
// popupExec(driver, script) → runs JS inside the popup via Cu.Sandbox
```

### popupExec

Runs JavaScript inside the popup's window context. Scripts have access to `document`, `window`, and all popup globals (e.g. `togglePanel`, `currentViewMode`).

```js
// Query DOM
const modes = await popupExec(driver, `
    return document.querySelectorAll('[data-mode]').length;
`);

// Click elements
await popupExec(driver, 'document.querySelector(\'[data-mode="faceoff"]\').click()');

// Access popup globals
await popupExec(driver, 'togglePanel("body")');
```

Scripts are wrapped in an IIFE internally (`(function(){ ... })()`) because `Cu.evalInSandbox` runs as script-level code where bare `return` isn't valid.

For popup openings triggered asynchronously from page UI, do not call `popupExec` immediately after the click. `waitForPopupReady` proves that a loaded `popup.html` browser exists, but Firefox can retain that document after its panel closes. First wait for the source action to reach its success state (for example, WhatFont `Loading...` → `Opening...`; treat `Unavailable` as failure), then confirm `customizationui-widget-panel.state === 'open'` in chrome context before reading popup state. Otherwise `popupExec` may return the defaults from a stale, closed popup document.

### Integration tests (`tests/integration-popup.itest.js`)

Uses `node:test` (same runner as unit tests). The `.itest.js` extension keeps them out of the fast `npm test` glob.

## UI Elements

### Modes
- The first tab, `#shared-mode-tab`, has `data-mode="line-change"` or `data-mode="body-contact"` according to its selected mode. Long-press it or send Shift+Enter to switch. The other two tabs use `data-mode="faceoff"` and `data-mode="third-man-in"`.
- Active class: `.active`
- Body-contact auto-opens the body controls panel (no grip click needed)

### Font Displays
- `#line-source` (Sub out family list), `#line-font-display` (Sub in picker)
- `#body-font-display` (Body Contact)
- `#top-font-display`, `#bottom-font-display` (Face-off)
- `#serif-font-display`, `#sans-font-display`, `#mono-font-display` (Third Man In)

### Grips
- `#line-out-grip` (left), `#line-in-grip` (right), `#edit-favorites-line` (center)
- `#body-font-grip` (Body Contact)
- `#top-font-grip`, `#bottom-font-grip` (Face-off)
- `#serif-font-grip`, `#sans-font-grip`, `#mono-font-grip` (Third Man In)

### Controls Panels
- `#body-font-controls` supplies the template for top, bottom, serif, sans, mono, and the Line Change Sub in editor. Sub out has its own list panel.
- The standard font editors share controls for font display, size/line-height/weight sliders with text inputs and value displays, color selector, axes container, footer with favorite buttons + apply/reset
- Visibility toggled via `.visible` CSS class (use `togglePanel(position)`)

For Line Change browser commands, test surfaces, and expected results, see the
[desktop and Android regression checks](../../../../docs/architecture/MV3.md#line-change-regression-checks).

### Font Picker
- Modal: `#font-picker-modal`
- Opened by clicking a font display element

### Reusable Desktop Page Inspector

Use the skill-adjacent inspector for live desktop page and toolbar investigations instead of creating a new `ztemp/inspect-*.js` launcher for each site:

```bash
npm run build:latest
node .agents/skills/affo-testing/desktop-firefox-inspect.js \
  --url https://www.usatoday.com/story/... \
  --apply body=Lora \
  --expect-affo \
  --expect-toolbar \
  --dismiss '.gnt_mol_xb' \
  --snapshot-at 1000 \
  --snapshot-at 5000 \
  --selector article \
  --selector 'iframe[src*="overlay"]' \
  --out ztemp/desktop-firefox-inspect.json
```

The command opens Firefox Developer Edition with a fresh temporary profile and the built XPI. Supported inputs include `--url`, repeated `--apply <body|serif|sans|mono>=<font>`, arbitrary storage seeds through `--storage-json` or `--storage-file`, repeated `--selector`, `--frame-selector '<iframe selector>::<element selector>'`, and `--snapshot-at`, `--expect-affo`, `--expect-toolbar`, `--timeout` for pages held open by ad/interstitial activity, and optional `--screenshot`. Keep its report and screenshot output under `ztemp/`.

For pages with predictable interstitial markup, dismiss the overlay before snapshots rather than extending waits:

```bash
node .agents/skills/affo-testing/desktop-firefox-inspect.js \
  --url https://example.com/article \
  --dismiss 'button[aria-label="Close"]' \
  --dismiss-frame 'iframe[src*="overlay"]::button[aria-label="Close"]' \
  --out ztemp/desktop-firefox-inspect.json
```

Use `--dismiss` for a close control in the page and `--dismiss-frame '<iframe selector>::<close selector>'` when it lives inside a modal iframe. Both are optional and reported as clicked or not found; `--dismiss-timeout` controls how long the inspector waits for each control. When a modal's close selector is unknown, use repeated `--frame-selector` arguments to report candidate controls inside its iframe before choosing a dismissal selector. The inspector uses eager page loading so it can perform these actions once the DOM is ready even when long-running ads keep normal navigation open.

## Desktop popup panel details

- The popup opens inside the `customizationui-widget-panel` panel element in chrome context
- Panel state can be checked: `panel.state === 'open'`
- Close via: `document.getElementById('customizationui-widget-panel').hidePopup()`

## Limitations

- Some sites detect Selenium and show CAPTCHA (Wikipedia works fine)
- Requires Firefox Developer Edition and geckodriver started with `--allow-system-access`
- `popupExec` only works with `extensions.webextensions.remote=false` (in-process mode)

### Firefox Developer Edition updates

This procedure applies to macOS desktop Firefox Developer Edition (FDE).
From the repository root, record the installed build and check the same
updater state that Selenium reads.

```bash
rg '^(Version|BuildID)=' '/Applications/Firefox Developer Edition.app/Contents/Resources/application.ini'
node -p "require('./tests/selenium-helper').getFirefoxPendingUpdateInfo()"
```

1. With no pending update or recurring **Install Helper** prompt, use the
   installed FDE and the normal test commands. Investigate ordinary Selenium
   or extension failures independently.
2. For **Install Pending**, including a staged patch marked `applied`, or a
   recurring helper prompt, attempt the built-in update first. Launch the
   installed app normally, check **About Firefox Developer Edition**, let the
   update finish and use its restart action. Preserve the user's open work.
   If restarting would interrupt active work, use the isolated run below.
3. Repeat the build and updater checks after restart. Once the pending record
   clears and the installed build is verified, run the affected tests normally.
4. If authentication is required, the updater fails, or the prompt or pending
   record persists after restart, automatically continue with an isolated
   copy. Dismiss any authentication dialog opened for this attempt. Leave
   credentials, updater records and the installed application alone. Avoid
   repeated launches, reinstalling FDE or disabling the installed app's
   preflight. If the task specifically requires the newer build, report that
   requirement as outstanding and request user input only if necessary.

#### Isolated Firefox run on APFS

Use a unique directory under the repository's ignored `ztemp/`. Clone the
installed bundle with `cp -cR` on the same APFS volume. Use a stable source
bundle after any updater activity has stopped. Keep the existing XPI and
fresh Selenium profile workflow.

```bash
mkdir -p ztemp
affo_fde_dir=$(mktemp -d "$PWD/ztemp/fde.XXXXXXXX")
cp -cR '/Applications/Firefox Developer Edition.app' "$affo_fde_dir/Firefox Developer Edition.app"
rg '^(Version|BuildID)=' "$affo_fde_dir/Firefox Developer Edition.app/Contents/Resources/application.ini"
```

Check each command succeeded before continuing. The helper hardcodes the
binary and updater cache. Create a temporary CommonJS preload in the run
directory from the current `tests/selenium-helper.js`. In that copy only:

- Set `REPO_ROOT` to the absolute repository root so the XPI and temporary
  profiles still resolve correctly.
- Set `FIREFOX_BINARY` to the clone's `Contents/MacOS/firefox`. Derive
  `FIREFOX_UPDATE_CACHE_DIR` under `~/Library/Caches/Mozilla/updates/` from
  the clone's absolute bundle path without the leading slash or `.app`
  suffix. Keep the preflight enabled.
- After WebDriver starts, log `browserVersion` and `moz:buildID` from
  `await driver.getCapabilities()`. Compare with the clone's
  `application.ini` and check the running executable path if they differ.
- After the helper exports, append
  `require.cache[require.resolve(path.join(REPO_ROOT, 'tests/selenium-helper.js'))] = module;`
  so both the tests and the inspector use the temporary helper.

Build with `npm run build:latest` if needed. For the full suite use

```bash
node --require "$affo_fde_dir/helper.cjs" --test --test-concurrency=1 'tests/**/*.itest.js'
```

For focused runs or the inspector, put the same `--require` argument
immediately after `node` and preserve the requested test selection or
inspector options. Keep tracked helpers and test assertions unchanged.

Always clean up after success, failure or interruption. Quit the test
sessions, remove their disposable profiles and delete only the unique
directory created for this run, including the cloned app and preload.
Keep requested logs outside that directory. Report the browser version and
build actually tested, whether the isolated copy was used, why it was needed
and whether the installed update is still pending.
