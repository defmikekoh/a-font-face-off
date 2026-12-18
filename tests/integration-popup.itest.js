const { checkPageInfo } = require('../scripts/firefox-page-info');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openPopup, closePopup, popupExec, TEST_PAGE } = require('./selenium-helper');

const { readLineChangeLayout, assertLineChangeLayout } = require('./line-change-layout');

let driver;
let profileDir;

// Ordered workflow: every test shares one Firefox session, and the popup stays
// open between most tests. In particular, the compact-preview test needs the
// popup opened by "popup loads with mode tabs"; the Face-off and TMI checks
// continue through the selected mode; and the Body Contact checks continue
// from that same popup state. Run this file as a whole when testing those flows.
describe('Integration tests (ordered shared popup state)', () => {
    before(async () => {
        const ctx = await setup();
        driver = ctx.driver;
        profileDir = ctx.profileDir;
    });

    after(async () => {
        await teardown(driver, profileDir);
    });

    // -- Content Script test (runs first, before opening popup) --

    it('content script answers on the current page', async () => {
        await driver.get(TEST_PAGE);
        await checkPageInfo(driver, await driver.getCurrentUrl(), 10000);
        assert.equal(await driver.executeScript(
            "return document.documentElement.hasAttribute('data-affo-base')"
        ), false);
    });

    // -- Popup UI tests (real toolbar popup on the current page) --

    it('popup loads with mode tabs', async () => {
        // Opens the popup used by the following popup UI checks.
        await openPopup(driver);

        const tabCount = await popupExec(driver,
            "return document.querySelectorAll('[data-mode]').length"
        );
        assert.equal(tabCount, 3, 'Expected 3 mode tabs');

        const modes = await popupExec(driver, `
            return Array.from(document.querySelectorAll('[data-mode]'))
                .map(t => t.dataset.mode).sort();
        `);
        assert.deepEqual(modes, ['faceoff', 'line-change', 'third-man-in']);
    });

    it('shows a compact Preview above the applied substitutions in the native popup', async () => {
        // Requires the popup opened by the preceding test to remain open.
        await driver.wait(() => popupExec(driver, "return document.querySelectorAll('#line-source .line-source-option').length > 0 && !document.querySelector('#line-apply').disabled"), 15000);
        assertLineChangeLayout(assert, await popupExec(driver, `return (${readLineChangeLayout})();`));
    });

    it('keeps Line Change visible while adjusting a full-width slider', async () => {
        const result = await popupExec(driver, `
            const grip = document.getElementById('line-in-grip');
            const panel = document.getElementById('line-font-controls');
            const slider = document.getElementById('line-font-size');
            grip.click();
            slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, isPrimary: true }));
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            const state = {
                opacity: getComputedStyle(panel).opacity,
                width: slider.offsetWidth,
                available: slider.parentElement.clientWidth,
                gripValue: grip.hasAttribute('data-slider-value')
            };
            slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7 }));
            grip.click();
            return state;
        `);
        assert.equal(result.opacity, '1');
        assert.equal(result.gripValue, false);
        assert.ok(result.width > 0);
        assert.equal(result.width, result.available);
    });

    it('switches to faceoff mode and has cloned panels', async () => {
        await popupExec(driver, 'document.querySelector(\'[data-mode="faceoff"]\').click()');
        await driver.sleep(500);

        const active = await popupExec(driver,
            "return document.querySelector('[data-mode].active')?.dataset?.mode"
        );
        assert.equal(active, 'faceoff');

        // Wait for the mode-switch transition AND the browser-action panel resize
        // to settle (the popup can briefly report a collapsed body height right
        // after switching) before measuring the flex-column layout.
        await driver.wait(async () => popupExec(driver, `
            return !document.body.classList.contains('mode-switching') &&
                document.getElementById('panel-grips').getBoundingClientRect().height > 0 &&
                document.body.getBoundingClientRect().height >= 500;
        `), 5000);

        const defaults = await popupExec(driver, `
            return {
                topHeading: document.getElementById('top-font-name')?.textContent.trim(),
                topDisplay: document.getElementById('top-font-display')?.textContent.trim(),
                topPreviewStyle: document.getElementById('top-font-text')?.getAttribute('style') || '',
                bottomHeading: document.getElementById('bottom-font-name')?.textContent.trim(),
                bottomDisplay: document.getElementById('bottom-font-display')?.textContent.trim(),
                bottomPreviewStyle: document.getElementById('bottom-font-text')?.getAttribute('style') || '',
                topMinHeight: getComputedStyle(document.getElementById('top-font-section')).minHeight,
                bottomMinHeight: getComputedStyle(document.getElementById('bottom-font-section')).minHeight,
                bodyDisplay: getComputedStyle(document.body).display,
                topOverscrollBehavior: getComputedStyle(document.getElementById('top-font-section')).overscrollBehaviorY,
                bottomOverscrollBehavior: getComputedStyle(document.getElementById('bottom-font-section')).overscrollBehaviorY,
                previewPaintContainment: getComputedStyle(document.getElementById('font-preview-rink')).contain,
                comparisonPosition: getComputedStyle(document.getElementById('font-comparison')).position,
                gripsPosition: getComputedStyle(document.getElementById('panel-grips')).position,
                comparisonBottom: document.getElementById('font-comparison').getBoundingClientRect().bottom,
                previewRinkBottom: document.getElementById('font-preview-rink').getBoundingClientRect().bottom,
                gripsTop: document.getElementById('panel-grips').getBoundingClientRect().top,
                gripsBottom: document.getElementById('panel-grips').getBoundingClientRect().bottom,
                viewportHeight: window.innerHeight,
                sectionHeightDifference: Math.abs(
                    document.getElementById('top-font-section').getBoundingClientRect().height -
                    document.getElementById('bottom-font-section').getBoundingClientRect().height
                )
            };
        `);
        assert.equal(defaults.topHeading, 'ABeeZee');
        assert.equal(defaults.topDisplay, 'ABeeZee');
        assert.match(defaults.topPreviewStyle, /font-family:\s*"?ABeeZee"?\s*,/);
        assert.equal(defaults.bottomHeading, 'Zilla Slab');
        assert.equal(defaults.bottomDisplay, 'Zilla Slab');
        assert.match(defaults.bottomPreviewStyle, /font-family:\s*"?Zilla Slab"?\s*,/);
        assert.equal(defaults.topMinHeight, '0px');
        assert.equal(defaults.bottomMinHeight, '0px');
        assert.equal(defaults.topOverscrollBehavior, 'contain');
        assert.equal(defaults.bottomOverscrollBehavior, 'contain');
        assert.equal(defaults.previewPaintContainment, 'paint');
        // Three-rectangle flex column: mode-tabs / #font-comparison (flex:1) /
        // #panel-grips (last row, height includes the gesture strip via
        // --panel-grips-total). The bar is the intrinsic last row, so it sits at the
        // bottom and the preview content ends exactly at the bar top — no overlap.
        assert.equal(defaults.bodyDisplay, 'flex');
        assert.equal(defaults.comparisonPosition, 'relative');
        assert.equal(defaults.gripsPosition, 'relative');
        assert.ok(
            Math.abs(defaults.gripsBottom - defaults.viewportHeight) < 1,
            `Face-off bottom bar should sit at the viewport bottom: ${JSON.stringify({
                gripsBottom: defaults.gripsBottom,
                viewportHeight: defaults.viewportHeight
            })}`
        );
        assert.ok(
            Math.abs(defaults.previewRinkBottom - defaults.gripsTop) < 1,
            `Face-off preview content should end exactly at the bottom bar (no overlap): ${JSON.stringify({
                previewRinkBottom: defaults.previewRinkBottom,
                gripsTop: defaults.gripsTop
            })}`
        );
        assert.ok(defaults.sectionHeightDifference < 1, 'Face-off preview halves should share the available height');

        // Verify cloned top/bottom control panels have correct elements
        const panels = await popupExec(driver, `
            return ['top', 'bottom'].map(pos => ({
                pos,
                panel: !!document.getElementById(pos + '-font-controls'),
                display: !!document.getElementById(pos + '-font-display'),
                sizeSlider: !!document.getElementById(pos + '-font-size'),
                sizeText: !!document.getElementById(pos + '-font-size-text'),
                weightSlider: !!document.getElementById(pos + '-font-weight'),
                weightStep: document.getElementById(pos + '-font-weight')?.step,
                axesContainer: !!document.getElementById(pos + '-axes-container'),
                applyBtn: !!document.getElementById('apply-' + pos),
                resetBtn: !!document.getElementById('reset-' + pos)
            }));
        `);
        for (const p of panels) {
            assert.ok(p.panel, `${p.pos} control panel exists`);
            assert.ok(p.display, `${p.pos} font display exists`);
            assert.ok(p.sizeSlider, `${p.pos} font-size slider exists`);
            assert.ok(p.sizeText, `${p.pos} font-size text input exists`);
            assert.ok(p.weightSlider, `${p.pos} font-weight slider exists`);
            assert.equal(p.weightStep, '50', `${p.pos} font-weight slider allows midpoint weights`);
            assert.ok(p.axesContainer, `${p.pos} axes container exists`);
            assert.ok(p.applyBtn, `${p.pos} apply button exists`);
            assert.ok(p.resetBtn, `${p.pos} reset button exists`);
        }
    });

    it('reveals the preview during a slider adjustment and restores the same drawer', async () => {
        const result = await popupExec(driver, `
            const grip = document.getElementById('top-font-grip');
            const panel = document.getElementById('top-font-controls');
            const slider = document.getElementById('top-font-size');
            grip.click();
            const opacity = () => getComputedStyle(panel).opacity;
            const states = [];
            for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) {
                slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, isPrimary: true }));
                states.push(opacity());
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                states.push(opacity(), grip.dataset.sliderValue);
                slider.dispatchEvent(new PointerEvent(end, { bubbles: true, pointerId: 7 }));
                states.push(opacity(), grip.getAttribute('aria-expanded'), grip.hasAttribute('data-slider-value'));
            }
            grip.click();
            return states;
        `);
        assert.deepEqual(result, Array(3).fill(['1', '0', '17px', '1', 'true', false]).flat());
    });

    it('keeps the newest Face-off font when an older load finishes later', async () => {
        // Requires the Face-off mode selected by the preceding test.
        const result = await popupExec(driver, `
            return (async () => {
                const originalGetOrCreate = getOrCreateFontDefinition;
                getOrCreateFontDefinition = async function(fontName) {
                    if (fontName === 'ABeeZee') {
                        await new Promise(resolve => setTimeout(resolve, 300));
                    }
                    return originalGetOrCreate(fontName);
                };
                try {
                    const staleLoad = loadFont('top', 'ABeeZee', { suppressImmediateSave: true });
                    await new Promise(resolve => setTimeout(resolve, 20));
                    await loadFont('top', 'Rubik', { suppressImmediateSave: true });
                    await staleLoad;
                    return {
                        heading: document.getElementById('top-font-name')?.textContent.trim(),
                        display: document.getElementById('top-font-display')?.textContent.trim(),
                        previewStyle: document.getElementById('top-font-text')?.getAttribute('style') || ''
                    };
                } finally {
                    getOrCreateFontDefinition = originalGetOrCreate;
                }
            })();
        `);

        assert.equal(result.heading, 'Rubik');
        assert.equal(result.display, 'Rubik');
        assert.match(result.previewStyle, /font-family:\s*"?Rubik"?\s*,/);
    });

    it('switches to third-man-in mode', async () => {
        await popupExec(driver, 'document.querySelector(\'[data-mode="third-man-in"]\').click()');
        await driver.sleep(500);

        const active = await popupExec(driver,
            "return document.querySelector('[data-mode].active')?.dataset?.mode"
        );
        assert.equal(active, 'third-man-in');

        const grips = await popupExec(driver, `
            return {
                serif: !!document.getElementById('serif-font-grip'),
                sans: !!document.getElementById('sans-font-grip'),
                mono: !!document.getElementById('mono-font-grip')
            };
        `);
        assert.ok(grips.serif, 'serif grip exists');
        assert.ok(grips.sans, 'sans grip exists');
        assert.ok(grips.mono, 'mono grip exists');

        // Verify cloned control panels have correct elements
        const panels = await popupExec(driver, `
            return ['serif', 'sans', 'mono'].map(pos => ({
                pos,
                panel: !!document.getElementById(pos + '-font-controls'),
                display: !!document.getElementById(pos + '-font-display'),
                sizeSlider: !!document.getElementById(pos + '-font-size'),
                weightSlider: !!document.getElementById(pos + '-font-weight'),
                weightStep: document.getElementById(pos + '-font-weight')?.step,
                axesContainer: !!document.getElementById(pos + '-axes-container'),
                applyBtn: !!document.getElementById('apply-' + pos),
                resetBtn: !!document.getElementById('reset-' + pos)
            }));
        `);
        for (const p of panels) {
            assert.ok(p.panel, `${p.pos} control panel exists`);
            assert.ok(p.display, `${p.pos} font display exists`);
            assert.ok(p.sizeSlider, `${p.pos} font-size slider exists`);
            assert.ok(p.weightSlider, `${p.pos} font-weight slider exists`);
            assert.equal(p.weightStep, '50', `${p.pos} font-weight slider allows midpoint weights`);
            assert.ok(p.axesContainer, `${p.pos} axes container exists`);
            assert.ok(p.applyBtn, `${p.pos} apply button exists`);
            assert.ok(p.resetBtn, `${p.pos} reset button exists`);
        }
    });

    it('offers Sroulette pools in the mono panel favorites picker', async () => {
        // Requires the popup left open in Third Man In by the preceding test.
        await popupExec(driver, `
            browser.storage.local.set({
                affoSubstackRoulette: true,
                affoSubstackRouletteSerif: ['Integration Serif'],
                affoSubstackRouletteSans: ['Integration Sans'],
                affoFavorites: {
                    'Integration Serif': { fontName: 'Lora', variableAxes: {} },
                    'Integration Sans': { fontName: 'Inter', variableAxes: {} }
                },
                affoFavoritesOrder: ['Integration Serif', 'Integration Sans']
            });
            document.querySelector('[data-mode="third-man-in"]').click();
            return true;
        `);
        await driver.sleep(300);

        await popupExec(driver, `
            document.getElementById('mono-load-favorite-bar').click();
            return true;
        `);
        await driver.sleep(300);

        const result = await popupExec(driver, `
            const serifChoice = document.querySelector('.sroulette-favorite-item[data-sroulette-pool="serif"]');
            const sansChoice = document.querySelector('.sroulette-favorite-item[data-sroulette-pool="sans"]');
            if (serifChoice) serifChoice.click();
            return {
                hasSerifChoice: !!serifChoice,
                hasSansChoice: !!sansChoice,
                state: getCurrentPanelState('mono'),
                display: document.getElementById('mono-font-display')?.textContent.trim()
            };
        `);

        assert.equal(result.hasSerifChoice, true, 'Mono favorites should offer the configured serif pool');
        assert.equal(result.hasSansChoice, true, 'Mono favorites should offer the configured sans pool');
        assert.deepEqual(result.state, { kind: 'sroulette', pool: 'serif' });
        assert.equal(result.display, 'Sroulette Serif');
    });

    it('switches to body-contact mode', async () => {
        // Continues the shared popup workflow from Third Man In.
        await popupExec(driver, "document.querySelector('#shared-mode-tab').dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', shiftKey:true }))");
        await driver.sleep(500);

        const active = await popupExec(driver,
            "return document.querySelector('[data-mode].active')?.dataset?.mode"
        );
        assert.equal(active, 'body-contact');
    });

    it('body panel is visible in body-contact mode', async () => {
        // Uses the Body Contact mode persisted by the preceding test, then
        // closes and reopens the popup to verify that mode's restored panel.
        await closePopup(driver);
        await driver.sleep(300);
        await openPopup(driver);

        await driver.wait(() => popupExec(driver, "return !!document.querySelector('#line-source .line-source-option') && document.querySelector('#line-source').getAttribute('aria-disabled') !== 'true'"), 15000);
        await popupExec(driver, "document.querySelector('#shared-mode-tab').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }))");
        await driver.wait(() => popupExec(driver, "return document.body.classList.contains('view-body-contact') && document.querySelector('#body-font-controls').classList.contains('visible')"), 5000);

        const hasVisible = await popupExec(driver, `
            const panel = document.getElementById('body-font-controls');
            return panel ? panel.classList.contains('visible') : null;
        `);
        assert.notEqual(hasVisible, null, 'body font controls element should exist');
        assert.equal(hasVisible, true, 'body font controls should be visible in body-contact mode');
    });

    it('sroulette selection resets controls and marker clears the body panel', async () => {
        // Requires the Body Contact panel opened by the preceding test.
        await popupExec(driver, 'document.querySelector(\'[data-mode="body-contact"]\').click()');
        await driver.sleep(300);

        const result = await popupExec(driver, `
            const sizeGroup = document.querySelector('#body-font-controls .control-group[data-control="font-size"]');
            const lineHeightGroup = document.querySelector('#body-font-controls .control-group[data-control="line-height"]');
            const sizeSlider = document.getElementById('body-font-size');
            const sizeText = document.getElementById('body-font-size-text');
            const lineHeightSlider = document.getElementById('body-line-height');
            const lineHeightText = document.getElementById('body-line-height-text');
            if (sizeGroup) sizeGroup.classList.remove('unset');
            if (sizeSlider) sizeSlider.value = '24';
            if (sizeText) sizeText.value = '24';
            if (lineHeightGroup) lineHeightGroup.classList.remove('unset');
            if (lineHeightSlider) lineHeightSlider.value = '1.9';
            if (lineHeightText) lineHeightText.value = '1.9';

            markPanelAsSroulette('body', 'serif');
            const selected = {
                panelState: getCurrentPanelState('body').kind,
                sizeValue: sizeSlider ? sizeSlider.value : null,
                sizeTextValue: sizeText ? sizeText.value : null,
                sizeGroupUnset: sizeGroup ? sizeGroup.classList.contains('unset') : null,
                lineHeightValue: lineHeightSlider ? lineHeightSlider.value : null,
                lineHeightTextValue: lineHeightText ? lineHeightText.value : null,
                lineHeightGroupUnset: lineHeightGroup ? lineHeightGroup.classList.contains('unset') : null
            };

            const marker = document.querySelector('#body-font-controls .sroulette-wheel-marker');
            if (marker) marker.click();

            const panel = document.getElementById('body-font-controls');
            const display = document.getElementById('body-font-display');
            const preview = document.getElementById('body-font-text');
            const groups = Array.from(panel.querySelectorAll('.control-group'));

            return {
                markerExisted: !!marker,
                selected,
                displayText: display ? display.textContent.trim() : null,
                showingSroulette: display ? display.classList.contains('sroulette-display') : null,
                markerCount: panel.querySelectorAll('.sroulette-wheel-marker').length,
                sizeDisabled: sizeSlider ? sizeSlider.disabled : null,
                sizeValue: sizeSlider ? sizeSlider.value : null,
                sizeTextValue: sizeText ? sizeText.value : null,
                allGroupsUnset: groups.every(group => group.classList.contains('unset')),
                panelState: getCurrentPanelState('body').kind,
                previewStyle: preview ? preview.getAttribute('style') || '' : ''
            };
        `);

        assert.equal(result.markerExisted, true, 'Sroulette marker should render');
        assert.equal(result.selected.panelState, 'sroulette');
        assert.equal(result.selected.sizeValue, '17');
        assert.equal(result.selected.sizeTextValue, '17');
        assert.equal(result.selected.sizeGroupUnset, true);
        assert.equal(result.selected.lineHeightValue, '1.5');
        assert.equal(result.selected.lineHeightTextValue, '1.5');
        assert.equal(result.selected.lineHeightGroupUnset, true);
        assert.equal(result.displayText, 'Default');
        assert.equal(result.showingSroulette, false);
        assert.equal(result.markerCount, 0);
        assert.equal(result.sizeDisabled, false);
        assert.equal(result.sizeValue, '17');
        assert.equal(result.sizeTextValue, '17');
        assert.equal(result.allGroupsUnset, true);
        assert.equal(result.panelState, 'empty');
        assert.equal(result.previewStyle.includes('24px'), false, 'preview should not keep stale font size');
    });

    it('font display shows a font name', async () => {
        const fontName = await popupExec(driver, `
            const display = document.getElementById('body-font-display');
            return display ? display.textContent.trim() : null;
        `);
        assert.ok(fontName, 'font display should show a font name');
        assert.ok(fontName.length > 0, 'font name should not be empty');
    });

    it('font picker opens when font display is clicked', async () => {
        await popupExec(driver, 'document.getElementById("body-font-display").click()');
        await driver.sleep(500);

        const pickerVisible = await popupExec(driver, `
            const picker = document.getElementById('font-picker-modal');
            if (!picker) return false;
            return getComputedStyle(picker).display !== 'none';
        `);
        assert.ok(pickerVisible, 'font picker modal should be visible after clicking font display');

        // Close picker
        await popupExec(driver, `
            document.getElementById('font-picker-close').click();
        `);
        await driver.sleep(300);
    });

    it('font-size slider updates text input', async () => {
        await popupExec(driver, `
            const slider = document.getElementById('body-font-size');
            if (slider) {
                slider.value = '24';
                slider.dispatchEvent(new Event('input', { bubbles: true }));
            }
        `);
        await driver.sleep(200);

        const newValue = await popupExec(driver,
            "return document.getElementById('body-font-size-text')?.value"
        );
        assert.equal(newValue, '24', 'text input should reflect slider value');
    });

    it('saves and reloads a favorite through the popup controls', async () => {
        await popupExec(driver, `
            const size = document.getElementById('body-font-size');
            size.value = 23;
            size.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('body-save-favorite-bar').click();
            document.getElementById('save-modal-name').value = 'UI cleanup regression';
            document.getElementById('save-modal-save').click();
            document.getElementById('custom-alert-ok').click();
            return true;
        `);
        await driver.wait(async () => popupExec(driver, `
            return browser.storage.local.get('affoFavorites').then(data =>
                data.affoFavorites?.['UI cleanup regression']?.fontSize === 23);
        `), 5000);
        await popupExec(driver, `
            const size = document.getElementById('body-font-size');
            size.value = 26;
            size.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('body-load-favorite-bar').click();
            return true;
        `);
        await driver.wait(async () => popupExec(driver, `
            const item = document.querySelector('[data-favorite-name="UI cleanup regression"]');
            if (!item) return false;
            item.click();
            return true;
        `), 5000);
        await driver.wait(async () => popupExec(driver, `
            return getCurrentUIConfig('body')?.fontSize === 23 &&
                !document.getElementById('favorites-popup').classList.contains('visible');
        `), 5000);
        assert.equal(await popupExec(driver, "return document.getElementById('body-font-size-text').value;"), '23');
    });

    it('resets shared controls in every panel without storing display defaults', async () => {
        const results = await popupExec(driver, `
            return ['top', 'bottom', 'body', 'serif', 'sans', 'mono'].map(position => {
                clearSroulettePanelState(position);
                setFontSizeUnit(position, 'scale', { value: 135, activate: true });
                const panel = document.getElementById(position + '-font-controls');
                for (const [id, value] of [['line-height', 2], ['letter-spacing', 0.1], ['font-weight', 700], ['font-style', 'italic']]) {
                    const control = document.getElementById(position + '-' + id);
                    control.value = value;
                    control.closest('.control-group').classList.remove('unset');
                }
                resetFontForPosition(position);
                return {
                    position,
                    values: ['font-size', 'font-size-text', 'line-height', 'line-height-text', 'letter-spacing', 'letter-spacing-text', 'font-weight', 'font-style', 'font-color']
                        .map(id => document.getElementById(position + '-' + id).value),
                    active: panel.querySelectorAll('.control-group[data-control]:not(.unset)').length,
                    config: getCurrentUIConfig(position)
                };
            });
        `);
        for (const result of results) {
            assert.deepEqual(result.values, ['17', '17', '1.5', '1.5', '0', '0', '400', 'normal', 'default'], result.position);
            assert.equal(result.active, 0, result.position);
            for (const key of ['fontSize', 'fontSizeScale', 'lineHeight', 'letterSpacing', 'fontWeight', 'fontStyle', 'fontColor']) {
                assert.equal(Object.hasOwn(result.config || {}, key), false, result.position + ': ' + key);
            }
        }
    });

    it('individual reset buttons preserve neighboring controls', async () => {
        const result = await popupExec(driver, `
            const size = document.getElementById('body-font-size');
            size.value = 23;
            size.dispatchEvent(new Event('input', { bubbles: true }));
            const spacing = document.getElementById('body-letter-spacing');
            spacing.value = 0.1;
            spacing.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('#body-font-controls .axis-reset-btn[data-control="letter-spacing"]').click();
            return { config: getCurrentUIConfig('body'), spacing: spacing.value,
                text: document.getElementById('body-letter-spacing-text').value };
        `);
        assert.equal(result.config.fontSize, 23);
        assert.equal(Object.hasOwn(result.config, 'letterSpacing'), false);
        assert.equal(result.spacing, '0');
        assert.equal(result.text, '0');
    });

    it('consumes a page-font draft into Face-off top without saving it', async () => {
        await popupExec(driver, `
            return browser.storage.local.set({
                affoUIState: {
                    'body-contact': {},
                    faceoff: {
                        topFont: { fontName: 'Lora', variableAxes: {} },
                        bottomFont: { fontName: 'Rubik', variableAxes: {} }
                    },
                    'third-man-in': {}
                },
                affoFaceoffPageFontDraft: {
                    createdAt: Date.now(),
                    sourceUrl: location.href,
                    config: {
                        fontName: 'Ephemeral Test Font',
                        fontWeight: 300,
                        fontSize: 17,
                        lineHeight: 1.45,
                        variableAxes: { wght: 500 },
                        fontFaceRule: '@font-face { font-family: "Ephemeral Test Font"; src: local("Arial"); font-weight: 200 900; }'
                    },
                    fontDefinition: {
                        axes: ['wght'],
                        defaults: { wght: 400 },
                        ranges: { wght: [200, 900] }
                    }
                }
            }).then(() => true);
        `);
        await closePopup(driver);
        await openPopup(driver);
        await driver.sleep(1000);

        const state = await popupExec(driver, `
            return browser.storage.local.get(['affoUIState', 'affoFaceoffPageFontDraft']).then((stored) => {
                const topAxis = {
                    value: document.getElementById('top-wght')?.value,
                    min: document.getElementById('top-wght')?.min,
                    max: document.getElementById('top-wght')?.max,
                    active: !document.querySelector('#top-font-controls .control-group[data-axis="wght"]')?.classList.contains('unset')
                };
                const topPreviewStyle = document.getElementById('top-font-text')?.getAttribute('style') || '';
                const weightHint = document.getElementById('top-font-weight-override');
                const initialWeightHint = { text: weightHint.textContent, hidden: weightHint.classList.contains('hidden') };
                document.querySelector('#top-font-controls .control-group[data-axis="wght"] .axis-reset-btn')?.click();
                const resetAxisValue = document.getElementById('top-wght').value;
                const resetWeight = {
                    cssWeight: document.getElementById('top-font-text').style.fontWeight,
                    variations: document.getElementById('top-font-text').style.fontVariationSettings,
                    hintHidden: weightHint.classList.contains('hidden'),
                    config: getCurrentUIConfig('top')
                };
                document.querySelector('#top-font-controls .axis-reset-btn[data-control="weight"]').click();
                const axis = document.getElementById('top-wght');
                axis.value = 470;
                axis.dispatchEvent(new Event('input', { bubbles: true }));
                axis.dispatchEvent(new Event('change', { bubbles: true }));
                const axisOnly = {
                    cssWeight: document.getElementById('top-font-text').style.fontWeight,
                    variations: document.getElementById('top-font-text').style.fontVariationSettings,
                    hintHidden: weightHint.classList.contains('hidden'),
                    config: getCurrentUIConfig('top')
                };
                return {
                    activeMode: document.querySelector('[data-mode].active')?.dataset?.mode,
                    topFont: document.getElementById('top-font-display')?.textContent.trim(),
                    bottomFont: document.getElementById('bottom-font-display')?.textContent.trim(),
                    topFontSize: document.getElementById('top-font-size-text')?.value,
                    topLineHeight: document.getElementById('top-line-height-text')?.value,
                    topPreviewStyle,
                    initialWeightHint,
                    resetWeight,
                    axisOnly,
                    topApplyDisabled: document.getElementById('apply-top')?.disabled,
                    topSaveDisabled: document.getElementById('top-save-favorite-bar')?.disabled,
                    topAxis,
                    resetAxisValue,
                    injectedRule: !!document.getElementById('affo-custom-font-Ephemeral-Test-Font'),
                    draftPresent: !!stored.affoFaceoffPageFontDraft,
                    savedTopFont: stored.affoUIState?.faceoff?.topFont?.fontName
                };
            });
        `);

        assert.equal(state.activeMode, 'faceoff');
        assert.equal(state.topFont, 'Ephemeral Test Font');
        assert.equal(state.bottomFont, 'Rubik');
        assert.equal(state.topFontSize, '17');
        assert.equal(state.topLineHeight, '1.45');
        assert.match(state.topPreviewStyle, /Ephemeral Test Font/);
        assert.match(state.topPreviewStyle, /font-weight:\s*300/);
        assert.deepEqual(state.initialWeightHint, { text: 'Overridden by wght: 500', hidden: false });
        assert.equal(state.resetWeight.cssWeight, '300');
        assert.equal(state.resetWeight.variations, '');
        assert.equal(state.resetWeight.hintHidden, true);
        assert.equal(state.resetWeight.config.fontWeight, 300);
        assert.equal(state.resetWeight.config.variableAxes.wght, undefined);
        assert.equal(state.axisOnly.cssWeight, '470');
        assert.equal(state.axisOnly.variations, '"wght" 470');
        assert.equal(state.axisOnly.hintHidden, true);
        assert.equal(state.axisOnly.config.fontWeight, undefined);
        assert.equal(state.axisOnly.config.variableAxes.wght, 470);
        assert.match(state.topPreviewStyle, /font-variation-settings:\s*"wght" 500/);
        assert.equal(state.topApplyDisabled, true);
        assert.equal(state.topSaveDisabled, true);
        assert.deepEqual(state.topAxis, { value: '500', min: '200', max: '900', active: true });
        assert.equal(state.resetAxisValue, '400');
        assert.equal(state.injectedRule, true);
        assert.equal(state.draftPresent, false, 'one-shot page-font draft should be removed after opening');
        assert.equal(state.savedTopFont, 'Lora', 'ephemeral top font should not replace saved Face-off state');
    });
    it('restores independent italic/slant axes and clears their hints on reset', async () => {
        const state = await popupExec(driver, `
            return (async () => {
                const definition = getEffectiveFontDefinition('Ephemeral Test Font');
                definition.axes = ['wght', 'ital', 'slnt'];
                definition.defaults = { wght: 400, ital: 0, slnt: 0 };
                definition.ranges = { wght: [200, 900], ital: [0, 1], slnt: [-5, 5] };
                definition.steps = { wght: 1, ital: 1, slnt: 1 };
                await applyFontConfig('top', {
                    fontName: 'Ephemeral Test Font', fontStyle: 'italic',
                    variableAxes: { ital: 0, slnt: -5 }
                });
                const preview = document.getElementById('top-font-text');
                const hint = document.getElementById('top-font-style-axes');
                const restored = {
                    style: preview.style.fontStyle,
                    axes: preview.style.fontVariationSettings,
                    hint: hint.textContent,
                    hidden: hint.classList.contains('hidden'),
                    payload: await buildPayload('top')
                };
                document.querySelector('#top-font-controls [data-axis="ital"] .axis-reset-btn').click();
                const withoutItal = { hint: hint.textContent, config: getCurrentUIConfig('top') };
                document.querySelector('#top-font-controls [data-axis="slnt"] .axis-reset-btn').click();
                const reset = { style: preview.style.fontStyle, hidden: hint.classList.contains('hidden'), config: getCurrentUIConfig('top') };
                document.querySelector('#top-font-controls .axis-reset-btn[data-control="style"]').click();
                const slant = document.getElementById('top-slnt');
                slant.value = 3;
                slant.dispatchEvent(new Event('input', { bubbles: true }));
                slant.dispatchEvent(new Event('change', { bubbles: true }));
                const slantOnly = { style: preview.style.fontStyle, axes: preview.style.fontVariationSettings, hint: hint.textContent };
                return { restored, withoutItal, reset, slantOnly };
            })();
        `);
        assert.equal(state.restored.style, 'italic');
        assert.match(state.restored.axes, /"ital" 0/);
        assert.match(state.restored.axes, /"slnt" -5/);
        assert.match(state.restored.hint, /Italic axis: 0 controls italic design/);
        assert.match(state.restored.hint, /Italic face with explicit slant: −5°/);
        assert.equal(state.restored.hidden, false);
        assert.deepEqual(state.restored.payload.variableAxes, { ital: 0, slnt: -5 });
        assert.equal(state.restored.payload.fontStyle, 'italic');
        assert.equal(state.withoutItal.config.variableAxes.ital, undefined);
        assert.doesNotMatch(state.withoutItal.hint, /Italic axis/);
        assert.equal(state.reset.style, 'italic');
        assert.equal(state.reset.hidden, true);
        assert.deepEqual(state.reset.config.variableAxes, {});
        assert.equal(state.slantOnly.style, 'oblique -3deg');
        assert.equal(state.slantOnly.axes, '"slnt" 3');
        assert.equal(state.slantOnly.hint, 'Explicit slant: 3°');
    });
});
