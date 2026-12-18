# Desktop Chrome for Testing

When inspecting a user's existing Chrome tab, preserve its exact URL before navigating away. Chrome's address bar can hide `https://` and `www`, so do not reconstruct an explicit URL by adding a scheme to the displayed text. Select the address and copy the full URL, or read the tab's full URL through the browser interface. Prefer opening `chrome://extensions` in a separate tab, or use Back to return to the original page. After an error, check the exact hostname before attributing it to DNS or connectivity. For example, the displayed `robkhenderson.com/...` may represent `https://www.robkhenderson.com/...`; explicitly entering `https://robkhenderson.com/...` can fail even though the original page works.

Use `npm run test:chrome` as the repeatable desktop Chromium extension check.
The runner (`scripts/test-desktop-chromium.js`) uses the existing Selenium
dependency, automatically loads the generated unpacked extension into a fresh
profile under `ztemp/`, and quits Chrome and removes that profile afterward.
Selenium Manager caches the pinned Chrome for Testing and matching ChromeDriver
under `ztemp/selenium/`; it does not use the user's normal Chrome profile.

The shared assertions in `scripts/chromium-smoke.js` also power the Android
Chromium runner. Desktop coverage includes MV3/content initialization, popup
mode switching, remote-font Apply and Body Reset, three-family TMI, installed
DNR rules, WhatFont, USER-origin CSS insertion/removal, persisted domain state
and tracked CSS cleanup after service-worker restart, and new extension errors.
Desktop Chrome can reuse a worker target ID: prove restart through the stopped
lifecycle event and a fresh global context, not target-ID inequality.

The default is headless. `AFFO_CHROME_HEADED=1 npm run test:chrome` shows the
browser; `AFFO_CHROME_VERSION=stable npm run test:chrome` explicitly tests current
Stable, while an exact version selects a reproducible build. Keep the pinned
default unless deliberately updating it. Read
[desktop Chrome smoke details](../../../../docs/architecture/MV3.md#desktop-chrome-smoke)
for the pin and setup. Results and actual browser version are recorded in
`ztemp/desktop-chromium-test.json`.

The run needs example.com and Google Fonts connectivity, local browser/debugging
port access, and downloads on first use. Distinguish infrastructure failures
from extension failures. Popup assertions cover an **extension tab**, even in
headed mode; use separate native-panel checks for browser-action behavior. The
DNR assertion checks rule configuration, not actual page script blocking. Keep
Android Vivaldi verification for mobile layout, touch, and Vivaldi-specific
behavior; retain Firefox checks for Firefox behavior. The existing-profile Chrome
connector remains useful for page reconnaissance, separate from this smoke runner.
