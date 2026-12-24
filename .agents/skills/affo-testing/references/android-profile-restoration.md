# Firefox Android storage and restoration

Check [Android authorization](../SKILL.md#android-authorization) before any reset. Replace `my-android-device` with the configured target alias.

## Mobile browsing after a Nightly reset

The user prefers **Site settings → Always request desktop site** off. On an authorized reset of `org.mozilla.fenix`, keep normal-profile seeding enabled. The existing Marionette restoration writes the absent `desktop_browsing_key_2` boolean as false in Fenix's AndroidX `files/datastore/fenix_preferences.preferences_pb` before its verification restart. It preserves other entries. This is a Fenix preference for new tabs. Gecko preferences, UA overrides and the per-tab Desktop site switch do not set that default.

Check `normalProfileSeed.success`, `alwaysRequestDesktopSite === false` and an Android `afterRestartUserAgent` under that same result. Use the existing restart and avoid navigating Settings. This was verified on Nightly 164 with tablet-sized Android 16 emulation. The storage key is version-dependent. If verification fails, check [Mozilla's repository implementation](https://github.com/mozilla-firefox/firefox/blob/main/mobile/android/fenix/app/src/main/java/org/mozilla/fenix/browser/desktopmode/DesktopModeRepository.kt) before changing the harness.

This runs after temporary WebDriver checks and bookmark restoration. It does not change existing tabs, `--restore-normal-profile-only`, `--skip-normal-profile-seed` or `--skip-addon` runs. Do not edit a live user's DataStore.

## Extension storage and bookmarks

WebDriver inspections are unseeded by default. Only when a test explicitly passes `--seed-substack-roulette`, the temporary profile is seeded with favorite **Charis** (font family Charis SIL) in the Sroulette Serif pool and **Andika** in the Sroulette Sans pool. It also seeds Substack Roulette Line Change enabled with the default `Spectral -> Sroulette Serif` rule. Use `--skip-substack-roulette-seed` when a clean extension-storage state is specifically needed; `--seed-serif` and `--seed-sans` still allow one-run overrides.

These extension-storage seeds belong to geckodriver's temporary profile, not the normal Fenix profile subsequently used by `web-ext`. A successful `storageSeed.confirmedValues` report verifies only the WebDriver session; it does not establish persistent post-reset favorites. After quitting the temporary session, the harness restores bookmarks and separately restores favorites/pools in normal Fenix through `scripts/android-firefox-normal-profile.js`. The helper starts normal Fenix with a temporary GeckoView Marionette configuration and attaches geckodriver using `--connect-existing`, with no Android capabilities and no package-data reset. It checks the actual `/files/mozilla/` profile path, installs AFFO temporarily, merges the favorites, then restarts and reinstalls AFFO to verify persistence without writing again. It removes its configuration and forward, restores the prior Android debug-app and Note10 power settings, and leaves Nightly stopped. Run `web-ext` again to install the temporary extension for normal use; its stored choices persist. This does not enable Remote debugging via USB through the UI. Existing GeckoView configuration is a conflict to resolve, not a file to overwrite. Do not run another data-clearing WebDriver session to inspect that installation.

The usual post-reset favorite/pool defaults belong in the normal Fenix profile used by `web-ext`, once AFFO is installed there; they do not belong in ordinary temporary WebDriver sessions. Enable Sroulette and make Charis the sole selected member of the Serif pool and Andika the sole selected member of the Sans pool, so each pool deterministically uses that font. The storage values are `affoSubstackRoulette: true`, `affoSubstackRouletteSerif: ['Charis']`, `affoSubstackRouletteSans: ['Andika']`, and favorites `Charis: { fontName: 'Charis SIL', variableAxes: {} }` and `Andika: { fontName: 'Andika', variableAxes: {} }`. Preserve unrelated favorites if restoring into nonempty storage. Verify the stored values through an available extension context. Skip this setup for explicit clean-storage, no-addon, browser-only, or conflicting font-configuration tests; do not enable Remote debugging via USB through the UI solely to seed these defaults.

Use `--skip-normal-profile-seed` for a reset that intentionally leaves normal-profile extension storage empty, or `--skip-addon` for no-addon tests (which also skips restoration). `--skip-substack-roulette-seed` affects only the temporary test session. To restore the normal-profile defaults without another reset:

```bash
npm run inspect:android-firefox -- --target my-android-device --package org.mozilla.fenix --restore-normal-profile-only --out ztemp/normal-fenix-restored.json
```

Check `normalProfileSeed.success`, `profile`, `confirmedValues`, and `afterRestart` in the report. Unlike `storageSeed`, these describe the normal Fenix profile. A restoration failure makes the command fail; do not report successful persistent setup based only on the temporary session.

Unless skipped, after the reset and WebDriver inspection, the harness automatically restores the bookmarks maintained in [android-firefox-bookmarks.json](../../../../tests/fixtures/android-firefox-bookmarks.json). Restoration runs after `driver.quit()`, when Nightly has returned from geckodriver's temporary GeckoView surface to its normal fresh profile. Fenix does not support the WebExtensions bookmarks API and keeps its bookmark store outside Gecko's Places database, so the harness launches with `automationtest=true`, dismisses any observed VPN/CFR prompt, opens each listed URL, and uses resource/description-based ADB UI nodes to select **More options → Bookmark page**. It requires a visible `Saved in “Bookmarks”` confirmation, records the result in the JSON report, and force-stops Nightly afterward. This is a short, deterministic page-menu flow; do not replace it with fixed tap coordinates. Use `--skip-bookmarks` when a clean bookmark state is part of the test, or `--bookmarks <path>` for a deliberate alternate JSON list.

Do not rely on pre-existing Nightly profile state in the Android WebDriver path because session creation clears package data. For tests that specifically need deterministic roulette favorites and Line Change settings, opt in explicitly with `--seed-substack-roulette`:

```bash
npm run inspect:android-firefox -- --target my-android-device --package org.mozilla.fenix --allow-clear-package-data --url https://scottsumner.substack.com/p/the-odd-disappearance-of-the-business --seed-substack-roulette --expect-affo --settle 15000 --selector html --selector body --selector p --out ztemp/substack-seeded.json
```

The default Serif pool favorite is named `Charis` and uses the Google Fonts family `Charis SIL`; Sans uses `Andika`. Omit `--seed-substack-roulette` for ordinary runs.
