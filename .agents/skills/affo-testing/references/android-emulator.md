# S23 Ultra API 36 emulator

Check [Android authorization](../SKILL.md#android-authorization) first. The smoke suite starts a data-clearing Firefox session and skips bookmark restoration.

The optional `defaultEmulator` in the private config names an emulator alias.
The Firefox inspector uses it unless an explicit alias or serial is supplied.
If it is offline, start it on its configured port. For a disposable session use

```bash
"$HOME/Library/Android/sdk/emulator/emulator" -avd AFFO_S23_Ultra_API36 -port 5556 -read-only -no-snapshot-save -no-window -no-audio
```

The S23 profile uses 1440 × 3088 at 600 dpi, 110% font scale, three-button
navigation, eight virtual cores, 8 GiB RAM and host graphics. Android 16
uses a 120 Hz display mode. Timing and system UI can differ from Samsung
hardware. Use `emulator-5556` for this AVD. Verify the AVD name and primary user before making changes.

This emulator has no Play Store. For a persistent browser update, stop
the disposable instance and start the same AVD without `-read-only -no-snapshot-save`.
Use `adb -s SERIAL shell pm path PACKAGE` on the source device, pull every
split into `ztemp/` and install the matching set with
`adb -s EMULATOR install-multiple -r --user 0`. Preserve signing identity
and keep physical device data untouched.

For Firefox Nightly app updates specifically, use package
`org.mozilla.fenix`. After installing the APK set, verify the installed
version with `adb -s EMULATOR shell dumpsys package org.mozilla.fenix`
before starting the smoke lane.

See [Snapshot](vivaldi-snapshot.md) and [Canary](edge-canary.md) for browser-specific setup.

For the configured Android 16 emulator smoke test, use the command below.

```bash
npm run test:android:emulator
```

This builds the XPI and verifies the approved AVD identity before geckodriver starts. The smoke runner requests `--wait-complete` for DeepView and checks the page reply, article, and visible toolbar. It then exercises Line Change on the local font fixture. The general inspector accepts `interactive` or `complete` by default.

**Expected Nightly shutdown crash on the Android emulator.** Nightly 159 and 164 intermittently crashed in GeckoView with `MOZ_RELEASE_ASSERT(domWindow)` during `driver.quit()`, even without AFFO installed. The inspector records `Failed to decode response from marionette` in `quitError` on the final WebDriver `DELETE /session` request.

Keep the raw logs. If this is the only error and all checks, measurements, cleanup, and requested profile restoration succeeded, skip further investigation and omit it from progress updates and final reports. Investigate and report a failure that occurs earlier, has a different signature, compromises results, or interferes with cleanup or the next session.
