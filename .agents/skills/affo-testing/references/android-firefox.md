# Firefox Android inspection

Use [live-session inspection](live-session-inspection.md) for existing state. Review [Android authorization](../SKILL.md#android-authorization) before starting WebDriver. Replace `my-android-device` with the configured alias.

Use geckodriver 0.37.1 or later for Firefox Android automation. If an older Homebrew version is installed, run `brew update` and `brew upgrade geckodriver` as separate commands, then verify the version again. This minimum does not apply to desktop-only testing.

## Device power

For every configured Android target, the Firefox inspector enables USB
stay-awake for the run and disables it during cleanup, including after a failed
inspection or profile restoration. `--preflight-only` does not change the
setting. The inspector also wakes the screen during preflight; this does not
dismiss a secure keyguard.

## Preflight and inspection

Check device readiness without clearing Firefox data. Preflight still checks authorization and can wake the device.

```bash
npm run inspect:android-firefox -- --target my-android-device --package org.mozilla.fenix \
  --preflight-only --out ztemp/android-firefox-preflight.json
```

For fresh Android Firefox DOM and computed-style inspection on a configured target, use:

```bash
geckodriver --version  # require 0.37.1 or later for Android
npm run build:latest
npm run inspect:android-firefox -- --target my-android-device --package org.mozilla.fenix --allow-clear-package-data --expect-affo --out ztemp/android-firefox-inspect.json
```

Before interpreting Android toolbar visibility, scrolling, or click failures, read
[visible-page verification and reload comparisons](android-page-verification.md).
Firefox promotions or Home can cover a WebDriver-loaded page while DOM inspection
still succeeds; a populated DOM does not establish a visible test surface. The
harness passes `automationtest=true` to skip onboarding. Note10 Nightly 158.0a1
needed no startup-prompt dismissal in the verified run; observed VPN/CFR prompts
are still handled if present. See the reference for version-specific findings.

Before starting geckodriver, the script verifies the ADB transport and package, wakes the device, attempts a non-bypassing keyguard dismissal, records device/Firefox versions, and reports existing forwards and debugger sockets. It installs `web-ext-artifacts/latest.xpi` temporarily by default, opens the target URL, and writes JSON with AFFO markers plus computed CSS for selected selectors. Because Android geckodriver clears package data when the session starts, use `--skip-addon` only for no-addon/baseline page inspection or deliberately unusual sessions where add-on installation is handled another way.

Every run writes a timestamped trace log under `ztemp/geckodriver-android-*.log`; failed JSON reports include the last trace lines. Use `--geckodriver-log ztemp/<name>.log` when a stable filename is useful. Preserve the JSON and trace together when diagnosing `Process unexpectedly closed`, Marionette decode errors, or session-creation failures.

Read [profile restoration](android-profile-restoration.md) for seeding, post-reset bookmarks and persistent favorites. For emulator shutdown reporting see [emulator guidance](android-emulator.md).

For toolbar visibility or page-overlay investigations, explicitly select the toolbar iframe and any suspected blocking overlay. The report includes `display`, `visibility`, `opacity`, positioning, z-index, size, bounding rectangle, and inline style, so it can distinguish a hidden toolbar from a visible toolbar covered by unrelated page UI:

```bash
npm run inspect:android-firefox -- --target my-android-device --package org.mozilla.fenix --allow-clear-package-data \
  --url https://www.usatoday.com/story/... \
  --expect-affo --settle 5000 \
  --selector '#affo-left-toolbar-iframe' \
  --selector 'iframe[src*="overlay"]' \
  --selector '.gnt_mol_xb' \
  --out ztemp/android-firefox-toolbar-inspect.json
```

On USA Today, an acquisition/modal overlay may be present at the same time as a functioning AFFO toolbar. Its observed mobile close-control selector is `.gnt_mol_xb`; do not treat the overlay itself as proof that the toolbar failed to inject or display.

## Popup panel and page-font tab

The default inspector collects page DOM and CSS. Add `--test-line-change` for the popup touch workflow. The popup can render on different surfaces; identify and inspect the one used in the reported behavior:

- **Desktop**: a browser-action PANEL (sizes-to-content; CSS gives it a fixed `400x600`).
- **Firefox Android**: full-viewport UI can be a native browser-action surface at `popup.html`, or an ordinary extension tab at `popup.html?domain=…&sourceTabId=…` created by `openPopupFallback` (toolbar/one-shot page-font flows). The native surface may be absent from RDP `listTabs` even while visible on the phone. Identify the actual surface with the device UI and, from a real extension context, `browser.extension.getViews()` and `browser.tabs.query({})`. Preserve the user's entry path when reproducing a UI-specific issue. `popup-context.js` keys mobile sizing off `/Android/i` in the UA → `html.affo-mobile`.

On the Android 16 emulator with Nightly 159, `--expect-affo` enables geckodriver system access, resolves the installed extension URL and probes from a temporary extension tab. The production popup can stay closed. For touch behavior, `--test-line-change` opens the real popup tab from the fixture, taps controls through ADB and verifies the effects in the source page. For earlier privileged-context limitations and viewport measurements, see the [Note10 observations](android-page-verification.md#earlier-note10-popup-observations-and-inspection-examples).

## Firefox Android exits before Marionette

If session creation fails with `Process (pid=...) unexpectedly closed with unknown status` before add-on installation or navigation, inspect the geckodriver trace before blaming Nightly, AFFO, or the target page.

The geckodriver 0.37.0 false-exit signature on an unrooted Android device is:

```text
shell:kill -0 PID 2>/dev/null; echo $?
... << "1\n"
Android package org.mozilla.fenix has exited
Force stopping Android package: org.mozilla.fenix
```

In this case geckodriver mistakes a denied `kill -0` probe for process exit and force-stops a still-running Firefox process. Update and verify before retrying the data-clearing session:

```bash
brew update
brew upgrade geckodriver
geckodriver --version  # require 0.37.1 or later
```

A corrected 0.37.1 trace checks `test -d /proc/PID` and can proceed to `Connection to Marionette established`. Apply this diagnosis only when the old trace signature is present; otherwise continue with the captured trace and Android logs.
