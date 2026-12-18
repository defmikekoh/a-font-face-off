<p align="center">
  <img src="src/icons/icon.svg" width="128" alt="A Font Face-off icon">
</p>

# A Font Face-off

**A Firefox Android extension that replaces font families and sizes on Firefox web pages. Can also compare how 2 different ones look on your Android device before deciding to apply.**

<p align="center">
  <img src="docs/affo-face-off-mode.png" alt="Face-off comparing ABeeZee and Zilla Slab" width="300">
  <img src="docs/affo-line-change-mode.png" alt="Line Change replacing system-ui with Andika on example.org" width="300">
</p>

<p align="center">
  <img src="docs/affo-third-man-in-mode.png" alt="Third Man In showing the Serif, Sans, and Mono previews" width="300">
  <img src="docs/affo-third-man-in-mode-selection.png" alt="Third Man In with the Sans drawer open and Roboto set to 18 px" width="300">
</p>

Pick any Google Font at runtime, tune variable axes (weight, width, optical size, and more), and see how they actually render on real content. Just change the size if they're too small. No rebuilds, no font files bundled — everything loads on the fly. Even pick decimal size fonts to get the Goldilocks size.

I created this extension because looking at the Spectral font on my Android tablet on long articles made my eyes bleed.

## Four Ways to Use It

- **Line Change** — Replace one original page font family at a time. Open **Sub out** to choose the family and **Sub in** to choose its replacement and font settings. Tap **Highlight** to see the matching text on the page, then **Apply** to save the rule for the current scope. Remove individual rules with the trash buttons under **Substitutions**.
- **Body Contact** — Swap the reading font on any page. Long-press the shared Line Change tab to switch to Body Contact, or use Shift+Enter when the tab has keyboard focus.
- **Face-off** — Compare two fonts side-by-side in the popup. Pure comparison, no page changes.
- **Third Man In** — Three panels for Serif, Sans, and Mono. Each targets its font family type on the page independently.

## What Makes It Fun

- Full Google Fonts library at your fingertips via search + A-Z rail
- Variable axes sliders auto-generated from Google Fonts metadata. Go nuts on the Roboto Flex and Recursive fonts' multiple axes!
- Save favorites per panel, drag to reorder, load them back instantly
- Efficient CSS injection handles (mostly) everything — can adapt to aggressive style-clearing sites
- Add your own font-face css at-rules in the options UI. Can even be a variable font!
- No advertising SDKs or third-party analytics trackers — all code is open source

## Exploring variable fonts

1. Open the font picker from the **Font Family** control. Change **All fonts** to **Variable fonts** or an axis such as `wdth`; search narrows the results further. **Check custom fonts** fetches the configured families to include their detected axes.
2. Select a font, then find **Variable Axes** below **Basic Properties** in its controls panel. Choose a named instance there if the file provides one. For Google Fonts, click **Find named instances** in that section to read the web font on demand.
3. In **Variable Axes**, open **Animate axes** and press **Play** for a quick preview. To compare two designs, adjust the sliders and press **Set A**, then adjust them again and press **Set B**. Drag the blend slider or pause playback and choose **Use blend** to keep those coordinates. **Cancel** restores the preview.
4. **Optical sizing** is in **Basic Properties**, above **Variable Axes**. It offers Default, Auto, and Off. Reset the manual `opsz` slider in **Variable Axes** to let the browser follow this setting.

In **Settings → Custom CSS**, use **Scan installed fonts** where available, or **Scan font folder** to inspect files locally. Choose variable families, click **Add selected to editor**, then **Save**. The extension uses the installed fonts by name. A folder scan does not install fonts.

## Less Obvious Features

- **Current SIL fonts** — The full version 7 releases of Andika (sans), Charis (serif), and Gentium (serif) from [SIL International](https://software.sil.org/) are preconfigured and fetched at runtime from a GitHub mirror. Google Fonts currently provides older version 6.101 releases (under the names Andika, Charis SIL, and Gentium Plus), which lack newer OpenType improvements and can render some IPA tone-letter and combining-diacritic sequences incorrectly.
  - Just want a simple Violentmonkey/Tampermonkey user.js for the SIL fonts and don't want the full extension? There's one in userscripts/.
- **Unicode box drawing** — Use Iosevka Charon Mono from Google Fonts or the GitHub-hosted Iosevka Fixed SS05 extended-width build for fixed-pitch box-drawing and ASCII-art layouts.
- **Quick Pick** — Press the top-most button in the left toolbar (hockey stick and mask icon) to open a favorites panel directly on the page. Apply saved fonts without opening the popup. On Firefox for Android, hold the hockey mask or swipe right from it to open or resume the editor. A blue outline means this article already has an editor open.
- **Apply After Parsing** — Delay font application until a page’s HTML has finished parsing, which can help prevent font mismatches or layout issues. Configure per-domain in Quick Pick or Settings; reload pages after changing the setting.
- **Substack Roulette** — Randomly applies a different favorite font each time you visit a Substack page. Configure which favorites participate in options.
- **Cloud sync** — Sync domain settings, favorites, and custom fonts CSS via Google Drive or WebDAV.
- **Page Up/Down & Close Tab** — Toolbar buttons to scroll up or down by one viewport height (configurable overlap, long-press for alternate overlap), plus a close-tab button.

## Install

Firefox Android only. Download and install the signed `.xpi` from https://github.com/defmikekoh/a-font-face-off/releases/tag/firefox-test-latest .

## Privacy

This extension can process browsing activity (current tab URL/origin) to apply per-site font settings and support optional cloud sync features.

- Not sold to data brokers
- Not used for advertising
- Not used for creditworthiness, lending, housing, insurance, education admissions, criminal justice, employment, or healthcare decisions
- Optional sync backends (Google Drive or WebDAV) only transmit extension settings/configuration data needed for sync

See [PRIVACY.md](PRIVACY.md) for details.

## Acknowledgments

Built on the shoulders of:

- [Fontonic](https://github.com/amkhrjee/fontonic-firefox-android) by @amkhrjee — the main inspiration for this project
- [WhatFont Bookmarklet](https://github.com/chengyin/WhatFont-Bookmarklet) by @chengyin — packaged for font detection
- [Essential Buttons Toolbar](https://github.com/KristhianX/essential-buttons-toolbar) by @KristhianX — toolbar and options page UI

## Development

The repository pins its Node.js and Python versions in `.tool-versions`. With
[asdf](https://asdf-vm.com/) installed, set up the JavaScript and repo-local
Python dependencies with:

```bash
asdf install
npm install
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
```

Keep Python packages in `.venv/`; do not install the development requirements
into the shared asdf Python. Run Python-based repository tools with
`.venv/bin/python`, or activate the environment with `source .venv/bin/activate`.

Run the standard checks with:

```bash
npm test
npm run lint
```

## License

MIT License - see [LICENSE](LICENSE) file for details.
