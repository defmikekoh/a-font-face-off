# Vivaldi Snapshot on Note10 and Android emulator

## Device setup

Check [Android authorization](../SKILL.md#android-authorization) for `vivaldi-snapshot-profile-reset` before clearing Snapshot data. Keep Snapshot signed out of browser Sync. Reset for clean-install tests and retain the session for iterative debugging.

Do not use the Firefox geckodriver harness for Vivaldi. Use ADB for native UI and CDP for page/extension code. Verify visible popup layout with a screenshot as well as DOM measurements.

## Install the shared build

Verified with Snapshot 8.2.4147.50 on Android 12. Check the installed version each session with `adb -s SERIAL shell dumpsys package com.vivaldi.browser.snapshot`.

1. Run `npm run build:chromium` in AFFO.
2. For a clean-install case, reset only the approved Snapshot package:

   ```bash
   adb -s SERIAL shell pm clear --user 0 com.vivaldi.browser.snapshot
   ```

3. For an existing install, check the unpacked path in the extension manager and use its matching device directory. Reload AFFO after copying so Snapshot reads new manifest content-script entries. Copy the build contents (the `/.` matters when updating an existing directory):

   ```bash
   adb -s SERIAL push ztemp/chromium-mv3-src/. /sdcard/Download/affo-mv3
   adb -s SERIAL shell monkey -p com.vivaldi.browser.snapshot -c android.intent.category.LAUNCHER 1
   ```

4. Complete observed onboarding: Continue → Quick Start → Continue → choose blocking preference → Start Browsing. Use No Blocking when isolating AFFO from Vivaldi's built-in blocker.
5. Extensions menu → Manage extensions → Developer mode → Load unpacked.
6. In Android's folder picker, open internal storage → Download → affo-mv3 → Use this folder → Allow. The Download root itself cannot be selected, but its affo-mv3 subfolder can.
7. Confirm AFFO is enabled and has no manifest errors. Do not infer installation success from the picker closing.

No Chrome Web Store publication or CRX signing is required for this path. [Vivaldi's installation instructions](https://help.vivaldi.com/android/android-tools/extensions-on-android/).

## Identify the correct debugging socket

Run each ADB command separately, with the literal serial:

```bash
adb -s SERIAL shell pidof com.vivaldi.browser.snapshot
adb -s SERIAL shell cat /proc/net/unix
```

List the available sockets first. Snapshot has used both `chrome_devtools_remote_<PID>` and `chrome_devtools_remote` on the Note10. If the unsuffixed socket is listed, one example is:

```bash
adb -s SERIAL forward tcp:9235 localabstract:chrome_devtools_remote
curl -s http://127.0.0.1:9235/json/version
```

Require `Android-Package` to equal `com.vivaldi.browser.snapshot` before interacting with any target. If the endpoint fails or identifies another browser, check the other observed candidate matching Snapshot's PID and verify again. Then read `/json` for the test tabs. Rediscover sockets after a relaunch.

## Runtime inspection and regression script

Android's `/json` returns numeric page IDs as well as IDs created by CDP. Use the returned `webSocketDebuggerUrl`; do not substitute the distinct Target-domain target ID into a guessed URL. The extension service worker appears while awake, and may be absent while suspended. Opening an extension page or sending an extension message wakes it.

From `vivaldi://extensions`, `chrome.developerPrivate.getExtensionsInfo` can report extension IDs, enabled state, views, runtime errors, and manifest errors. This is a privileged browser page, not an API available inside AFFO.

For the repeatable runtime checks, open `https://example.com/`, `vivaldi://extensions`, and the installed extension's `popup.html?domain=example.com&sourceTabId=<actual-browser-tab-id>`. Obtain the browser tab ID from `browser.tabs.query` in an extension context; it is different from the CDP target ID. A popup extension tab exercises shared popup logic; separately test the native Extensions-menu popup with ADB.

```bash
node scripts/test-android-chromium.js --endpoint http://127.0.0.1:9235 --extension-id ACTUAL_INSTALLED_EXTENSION_ID --out ztemp/android-chromium-test.json
```

The script attaches to these existing test pages and records assertions. It does not select a device, reset data, or install the extension. Keep its output in `ztemp/`. Do not run it against a user's regular browser profile.

## Updating a loaded extension

For routine updates to an existing unpacked AFFO installation, use this
workflow. The folder picker is needed only for initial setup. Skip CRX packaging.

1. **Build.** Run `npm run build:chromium` to generate `ztemp/chromium-mv3-src/`.
2. **Push over ADB.** Run `npm run update:vivaldi` for the configured Note10 or
   `npm run update:vivaldi -- --target ALIAS` for another authorized Snapshot
   target. The command discovers the installed AFFO folder under Download
   from Snapshot's extension manager and pushes the build contents there.
3. **Reload AFFO through CDP.** The same command handles this step automatically.
   It calls `chrome.developerPrivate.reload` and checks the extension ID, folder,
   version, enabled state and manifest errors. Wait for success. The command
   closes its temporary manager tab and removes its ADB forward.
4. **Refresh the affected web page through CDP.** This step is separate.
   [Connect to Snapshot](#identify-the-correct-debugging-socket), rediscover
   the intended test tab in `/json` by URL and use its `webSocketDebuggerUrl`
   to send `Page.reload` with `{ignoreCache: true}`. Wait for the new content
   script marker and APIs before testing. Reopen any extension views you need
   because the reload invalidates old extension contexts.

For steps 1–3 on the Note10, run `npm run build:chromium && npm run update:vivaldi`.

## Verified results and pitfalls

The September 2026 Note10 run verified remote Lora loading, TMI's rendered Lora/Inter/Roboto Mono families with aggressive mode off, WhatFont activation, the Chromium DNR rule, USER-origin CSS insertion/removal, and exact Sroulette CSS removal after stopping/restarting the extension service worker. `ServiceWorker.enable` supplies the version ID; detach the worker debugger before `ServiceWorker.stopWorker`, then wake it through an extension message.

The native Extensions-menu popup appears in `/json` as `type: "other"`; ordinary popup tabs appear as `type: "page"`. Verify the actual native target, not a stale popup tab. Vivaldi's native popup sizes to content and requires AFFO's `affo-popup-panel` fixed-height rule; `100dvh` alone initially collapsed it to about 201 CSS pixels. Explicit popup tabs and Firefox Android retain viewport sizing.

Chromium serializes extension messages as JSON: native ArrayBuffers become empty objects. AFFO now base64-encodes binary `affoFetch` replies at the message boundary, preserving native ArrayBuffers in IndexedDB. A font downloaded by the worker is not proof it arrived intact; assert both computed font-family and FontFace load success.

The Extensions page retains old error records after reload. Record the initial IDs/occurrence counts and fail for new or incremented entries. Do not erase prior failures to claim a clean run. Reports distinguish pre-existing records from errors produced by the current test.


## Android 16 emulator

Use the S23 Ultra API 36 emulator for Android Chromium checks.
Check for Vivaldi Snapshot (`com.vivaldi.browser.snapshot`) before installing
and reuse the existing profile when available.

### Boot and install only when needed

Check `emulator-5556` explicitly; it may not be running. The existing AVD can be
started without a host window (ADB screenshots and CDP still work):

```bash
"$HOME/Library/Android/sdk/emulator/emulator" -avd AFFO_S23_Ultra_API36 -port 5556 -no-window -no-audio
```

The verified launch could not restore its saved snapshot because the renderer
configuration differed, then booted normally from disk. A transient `device
offline` during boot is not grounds to wipe the AVD or reset the shared ADB
server. Wait for boot before querying packages. Host launch logs belong in
`ztemp/`. Do not assume the emulator or its browser is still running merely
because a prior run succeeded.

If Vivaldi is absent, the verified installation used the Note10's installed
Snapshot package, copied read-only. Obtain its current APK paths with
`adb -s SERIAL shell pm path com.vivaldi.browser.snapshot`, then pull each
returned path separately into `ztemp/`. That build required both `base.apk`
and `split_chrome.apk`; do not hardcode the device's generated `/data/app/`
paths or install only the base split.

```bash
adb -s emulator-5556 install-multiple ztemp/vivaldi-snapshot-base.apk ztemp/vivaldi-snapshot-chrome.apk
npm run build:chromium
adb -s emulator-5556 push ztemp/chromium-mv3-src/. /sdcard/Download/affo-mv3
```

The emulator has no Google Play Store, so repeat this Note10-to-emulator APK
copy when Snapshot needs updating. Pull all paths returned by `pm path` and
install the complete same-version split set; do not install only `base.apk`.

On this emulator, `monkey` returned an error about physical system keys without
opening the browser. Tapping the observed Vivaldi Snapshot launcher icon worked.
Complete the existing Quick Start onboarding flow above; the smoke run used No
Blocking and declined notifications. Inspect fresh UI nodes before tapping.

### Extension loading and CDP

- Discover sockets anew. The emulator exposed **`chrome_devtools_remote`** with
  no PID suffix. Verify the `Android-Package` at `/json/version` before interacting. Port **9245**
  was used to keep emulator CDP separate from Note10 port 9235.
- An Android VIEW intent for `vivaldi://extensions` could not resolve. Navigating
  an existing Vivaldi page through CDP `Page.navigate` worked. Inside that page,
  `location.href` reported `chrome://extensions/`, while `/json` still reported
  `vivaldi://extensions/`. The existing smoke runner worked unchanged; do not
  change its target matching based only on the document's internal URL.
- In the extension manager, `chrome.developerPrivate.updateProfileConfiguration({
  inDeveloperMode: true })` and `chrome.developerPrivate.loadUnpacked({
  failQuietly: true })` opened the folder picker. Resolve the load promise
  asynchronously so Android UI interaction can proceed. Select Download →
  affo-mv3 → Use this folder → Allow. A notification prompt can intervene.
- The load promise resolving or picker closing is not sufficient proof. Wait
  until `chrome.developerPrivate.getExtensionsInfo` reports AFFO **ENABLED** with
  no manifest errors. It briefly returned an empty list before installation
  became visible during this run.
- Extension IDs, page IDs, and worker IDs are session/install observations.
  Rediscover them. Use returned WebSocket URLs, and obtain the actual source
  browser tab ID through `browser.tabs.query` in an extension context.

Prepare example.com, the extension manager, and AFFO's popup test tab using the
current extension ID and source tab ID, as described above. Run:

```bash
node scripts/test-android-chromium.js --endpoint http://127.0.0.1:9245 --extension-id ACTUAL_INSTALLED_EXTENSION_ID --out ztemp/vivaldi-emulator-smoke.json
```

The eight checks passed: MV3 installation/content injection; remote Lora Body
Apply with aggressive mode off; three-target TMI Apply; Chromium JavaScript
blocking; WhatFont activation; USER-origin CSS insertion/removal; Sroulette CSS
removal after service-worker restart; and no new runtime/manifest errors.

### Native popup check

A popup test tab does not prove native popup rendering. In this run,
`browser.action.openPopup()` from the test tab rejected with `Failed to open
popup`; the native **Extensions menu → A Font Face-off** entry opened it. This
API failure alone did not indicate an AFFO rendering failure.

Identify the native `/json` target by **`type: "other"`**, separate from the
popup test tab (`type: "page"`). Wait for startup to select a mode and populate
previews before judging a screenshot; the initial capture was temporarily blank.
The settled native popup used `affo-mobile affo-popup-panel`, measured **320×600
CSS pixels**, had a 476px preview region, and placed the grips bottom at 600px.
Device screenshots confirmed its native layout.

Face-off, TMI, and Body Contact mode switching worked. The smoke suite leaves
example.com configurations in storage: switching from configured TMI to Body
Contact can legitimately await the custom confirmation dialog. Inspect that
visible dialog before labeling an awaited CDP evaluation as hung. Confirming
clears the test-domain settings; `forceInit` is not a universal confirmation
bypass. Record this as test-state cleanup, not as a browser/profile reset.

Evidence from the run was saved under `ztemp/vivaldi-emulator-smoke.json`,
`ztemp/vivaldi-emulator-native.json`, and `ztemp/vivaldi-emulator-popup.png`.
These ignored artifacts and temporary CDP helpers are evidence, not maintained
skill APIs or prerequisites for future tests.
