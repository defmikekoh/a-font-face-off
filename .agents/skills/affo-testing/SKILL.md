---
name: affo-testing
description: Test and inspect A Font Face-off (AFFO) on Android Firefox Nightly, desktop Firefox and Chrome for Testing, Vivaldi Snapshot and Edge Canary. Use for extension regressions, live sessions, popup behavior, profiling, WebDriver and MV3 installation.
---

# A Font Face-off Extension Testing

Follow the [project defaults](../../../AGENTS.md). Use desktop Firefox for quick checks of shared logic and CSS. Confirm mobile behavior on the affected Android surface.

## Choose a test surface

| What to verify | Runner or route | Evidence |
|---|---|---|
| Firefox desktop popup interaction | `npm run test:integration`, or the relevant integration file after building | Assertions against the native toolbar popup and the affected page |
| Content-script readiness on a URL | Desktop Firefox inspector or `inspect:android-firefox` with `--expect-affo` | The inspected tab’s top frame answers `affoGetPageInfo` with its own URL |
| Reproducible Firefox Android touch behavior | `npm run test:android:emulator` or Android inspector with `--test-line-change` | Native control taps and resulting computed styles and highlight ranges |
| A failure in an existing Firefox Android session | [Live-session inspection](references/live-session-inspection.md) | Failing page, current profile and actual extension build observed together |
| Shared Chromium behavior | `npm run test:chrome` or prepared [Snapshot](references/vivaldi-snapshot.md) / [Canary](references/edge-canary.md) session | Extension-tab assertions and resulting page state |
| Native Android popup geometry or visibility | Reproduce through the reported entry point | Device screenshot or UI tree alongside DOM measurements |

Choose and run checks as part of the task, according to the changed behavior;
this is not a commit-triggered test policy. The user does not want automated
commit hooks. Do not add commit/push hooks or CI triggers without a request.
Start with relevant unit tests and lint for code changes, add the browser checks
that exercise the affected paths, and verify Android when mobile or browser-specific
behavior matters. Documentation-only edits do not require browser smoke runs.
Do not run every platform suite for every change.

## Desktop checks

- [Desktop Firefox](references/desktop-firefox.md) covers Developer Edition updates, Selenium prerequisites, native popup IDs and selectors, focused tests and the reusable page inspector. Check for updates before integration or inspector runs. Use `npm run test:integration` for the full suite.
- [Chrome for Testing](references/desktop-chromium.md) covers `npm run test:chrome`, version selection and CDP assertions. It exercises an extension tab. Native popup behavior needs separate verification.

## Android authorization

Start from the [example configuration](references/android-targets.example.json). Read `AFFO_ANDROID_TARGETS` if set, otherwise `ztemp/android-targets.json`. Keep actual identities and approvals private. Examples use `SERIAL` for the verified literal serial. Check the alias, serial, Android version, AVD where applicable, primary user 0, browser package and permitted operation. Example entries grant no permissions.

- Check `approvedOperations` for the relevant action, including `force-stop-relaunch`, `extension-install-reload-removal` or `browser-developer-settings`. None authorizes clearing a browser profile.
- Clearing Edge Canary or Vivaldi Snapshot requires `edge-canary-profile-reset` or `vivaldi-snapshot-profile-reset` respectively, or explicit authorization for that exact reset. These are manual checks before ADB actions. Keep disposable profiles signed out of Sync.
- Android geckodriver clears Firefox package data. Standing approval requires `firefox-profile-reset` and a matching package under a `browsers` key starting with `firefox`, such as `firefoxNightly`. The inspector checks the same target eligibility for preflight and restoration. A fresh session requires `--allow-clear-package-data`, which the emulator suite supplies automatically.
- Only with explicit one-time authorization for the exact device, user 0, package and action may the inspector use `--allow-unapproved-target`. This bypasses the standing identity check, as does `AFFO_ANDROID_ALLOW_UNAPPROVED_TARGET=1`. Verify identity independently and keep overrides out of persistent settings.

For direct ADB commands, substitute the verified literal serial and run one operation at a time. Keep captures and logs in `ztemp/`. Use the user skill `android-use` for ADB, scrcpy and device power preferences. Use `firefox-extension-debug` for general debugging techniques.

## Android Firefox

- Preserve existing sessions. Use [live-session inspection](references/live-session-inspection.md) for `web-ext run -t firefox-android`, DevTools/RDP, build identity, Apply timing and duplicate sockets.
- Prefer the [S23 Ultra API 36 emulator](references/android-emulator.md) for reproducible tests unless a specific device is required. Read startup, update and shutdown reporting guidance before `npm run test:android:emulator`.
- Read [Firefox Android inspection](references/android-firefox.md) for preflight, `npm run inspect:android-firefox`, toolbar visibility, touch checks and Marionette failures.
- Review [profile restoration](references/android-profile-restoration.md) before resets or when testing storage. Temporary WebDriver seeds and persistent Fenix favorites have separate verification.
- For visibility or reload issues read [page verification](references/android-page-verification.md). For native timing and sampling read [profiling](references/android-native-profiling.md).

For ordinary Nightly resets, leave **Site settings → Always request desktop site** off. The [normal-profile restoration](references/android-profile-restoration.md) sets this directly. Check the reported Android user agent after restart, especially on tablets. Do not reset an existing session to change its layout.

## Exploratory and intermittent regressions

For multi-step investigations use the `agent-device` skill's exploratory workflow. Keep a short evolving plan in `ztemp/` with the reported path, expected page effect, evidence, run budget and open questions. Start with the affected build and entry point. Choose the next variation from observed evidence.

| Scenario | Preserve the native action | Independent check |
|---|---|---|
| Reload stall | Repeat the reported menu refresh or pull gesture on the same article | Verify visible tab URL, loaded faces and computed family on visible paragraphs. Record elapsed observation time and connectivity. |
| Popup or grip regression | Open from the reported menu, drag and dismiss as reported | Compare device screenshot with viewport and control bounds. Reopen and read the retained value where persistence is expected. |
| Apply or line selection | Use the real Apply or line control | Verify the intended tab and frame, computed style and relevant highlight ranges. Check an unaffected element for unintended changes. |

For background repetitions prefer a focused harness that checks the page effect on every attempt. Keep native-only replay results separate. Use a single driver and a fixed build per target. Avoid concurrent rebuilds or profile changes. In custom runners, save the first failed iteration's screenshot, URL, page measurements and relevant logs before teardown. Bound reads from a stalled document and follow [native profiling](references/android-native-profiling.md) for sampling.

Review evidence against the original symptom independently of the runner's verdict. Report the exact path, build, attempted and planned counts, observed failures, blocked checks, recoveries and evidence paths. Verify fixes from the original start state. A successful retry does not erase a failure.

## Optional Android native checks with agent-device

Use the `agent-device` skill and its Android reference for command examples. Apply the Android authorization rules above. Saved-image comparison works with existing ADB captures. For live failures preserve the browser and debugging connection. Android `agent-device close` force-stops the package. Use a verified serial and dedicated session for controlled runs, with `--no-test-ime` for real keyboard and viewport tests.

- **Popup clipping or toolbar visibility** — capture the same native entry point, page, orientation, toolbar and keyboard state before and after the change. Compare clean device PNGs with `agent-device diff screenshot --baseline ztemp/before.png ztemp/after.png --out ztemp/delta.png --threshold 0 --json`. Check `data.match` even on exit 0. Relate changed regions to popup and viewport measurements. Keep an overlay of refs separate.
- **Slider and panel grips** — locate the control from a fresh screenshot, use a measured pan or alternating swipes, then verify the final control value, computed page style and visible highlights where applicable. Validate each orientation independently. Use native video for transient problems.
- **Repeated menu paths** — record the exact reported entry and return sequence with a positive destination wait. Confirm tab identity and page state with the browser inspector after replay. Preserve the first divergence before retrying or repairing a selector.
- **Jank** — compare frame health or capture Perfetto around a bounded interaction. Use the [Firefox profiling workflow](references/android-native-profiling.md) for Gecko stacks and font settlement. CLI action latency and a quiet accessibility tree cannot establish Apply timing.

## Chromium Android MV3

Use `npm run build:chromium` for shared MV3 source. Follow [Vivaldi Snapshot](references/vivaldi-snapshot.md) for unpacked installs or [Edge Canary](references/edge-canary.md) for CRX installation and WebDAV. Preserve existing sessions for iteration. For an installed Vivaldi Snapshot build, follow the [four-step update workflow](references/vivaldi-snapshot.md#updating-a-loaded-extension). Never use the Firefox harness with Chromium packages.

## Content Script Testing

Both Firefox inspectors support `--expect-affo`. They capture the inspected tab ID before opening a temporary extension tab, send the request to frame zero, verify the reply URL, then return to the source tab. The Android smoke suite also verifies the reply on its controlled Arial fixture.

## Maintain challenging test pages

Use [android-firefox-bookmarks.json](../../../tests/fixtures/android-firefox-bookmarks.json) as the shared AFFO regression list across desktop and Android browsers. Consult it when choosing pages for a change. When testing or investigating history reveals a reproducible site quirk, add the exact public page or update its existing entry during the same task. Keep useful cases after a fix and describe what to verify on a retest.

Each entry has a short `title`, a public HTTP(S) `url` and a one- or two-sentence `note` naming the symptom and any useful mode, platform, selector or font. Prefer a representative deep link over a homepage. Keep meaningful parameters, strip tracking and private data, and skip account-specific pages, local fixtures and routine successes. Every entry is opened and bookmarked after a standard Android Firefox reset. Run `node --test tests/android-firefox-bookmarks.test.js` after editing the list.

## Computer Use Boundary

Computer Use is the GUI escape hatch, not the default AFFO test path. Use it when the target is the Mac app UI itself:
- Firefox Developer Edition helper/update prompts, permission prompts, and browser chrome dialogs.
- `about:debugging` or DevTools windows when the workflow requires visible panel navigation.
- One-off visual confirmation of desktop browser state before deciding whether to automate with Selenium.

Do not use Computer Use for repeatable popup/content-script regression checks, real DOM/computed-style assertions, or Android page inspection when Selenium/geckodriver, the Android Firefox harness, Chrome CDP, or ADB can provide structured output.

## Skill maintenance

Keep Python development dependencies local to the repository. The asdf-managed
Python version comes from `.tool-versions`; install the pinned dependencies into
the ignored `.venv/` rather than the shared asdf interpreter:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
```

Run Python-backed skill tooling through `.venv/bin/python`. For example, validate
this skill with the validator bundled with Codex:

```bash
.venv/bin/python "$HOME"/.codex/skills/.system/skill-creator/scripts/quick_validate.py .agents/skills/affo-testing
```
