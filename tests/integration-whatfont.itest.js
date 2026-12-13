const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { By, until } = require('selenium-webdriver');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

let driver;
let profileDir;

async function writeExtensionStorage(values) {
    await openPopup(driver);
    try {
        await popupExec(driver, `
            return browser.storage.local.set(${JSON.stringify(values)}).then(() => true);
        `);
    } finally {
        await closePopup(driver);
    }
}

async function seedToolbarAppliedFontState() {
    const origin = await driver.executeScript('return location.hostname;');
    await writeExtensionStorage({
        affoToolbarEnabled: true,
        affoApplyMap: {
            [origin]: {
                body: { fontName: 'Lora', variableAxes: {} }
            }
        }
    });
}

async function waitForToolbarIframe() {
    return driver.wait(
        until.elementLocated(By.css('#affo-left-toolbar-iframe')),
        7000,
        'Toolbar iframe should appear after seeding applied font state'
    );
}

async function clickWhatFontToolbarButtonOnce() {
    const frame = await waitForToolbarIframe();
    await driver.switchTo().frame(frame);
    try {
        await driver.executeScript(`
            const button = document.getElementById('whatfont-button');
            if (!button) throw new Error('WhatFont button not found');
            button.click();
        `);
    } finally {
        await driver.switchTo().defaultContent();
    }
}

async function waitForWhatFontOverlay() {
    await driver.wait(async () => {
        return driver.executeScript(`
            const host = document.getElementById('__whatfont_shadow_host');
            return !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control'));
        `);
    }, 5000, 'WhatFont control should appear after one toolbar click');
}

describe('WhatFont toolbar integration', () => {
    before(async () => {
        const ctx = await setup();
        driver = ctx.driver;
        profileDir = ctx.profileDir;
    });

    after(async () => {
        await teardown(driver, profileDir);
    });

    it('captures page-realm FontFace constructor metadata at document start', async () => {
        const record = await driver.executeAsyncScript(`
            const done = arguments[arguments.length - 1];
            const eventName = '__affo_page_font_face_created_v1__';
            const timer = setTimeout(() => done(null), 3000);
            let capturedRecord = null;
            document.addEventListener(eventName, event => {
                capturedRecord = JSON.parse(event.detail);
            }, { once: true });
            const face = new FontFace('AFFO Capture Probe', 'local("Arial")', {
                weight: '600',
                style: 'normal'
            });
            document.fonts.add(face);
            face.load().then(() => {
                clearTimeout(timer);
                done(capturedRecord);
            }, error => {
                clearTimeout(timer);
                done({ error: String(error) });
            });
        `);

        assert.equal(record.family, 'AFFO Capture Probe');
        assert.equal(record.source, 'local("Arial")');
        assert.equal(record.descriptors.weight, '600');
        assert.equal(record.baseUrl, 'https://en.wikipedia.org/wiki/Typography');
    });

    it('activates WhatFont after one toolbar click when scripts are lazy-loaded', async () => {
        await seedToolbarAppliedFontState();
        await driver.navigate().refresh();
        await waitForToolbarIframe();

        await driver.executeAsyncScript(`
            const done = arguments[arguments.length - 1];
            const face = new FontFace('AFFO Capture Probe', 'local("Arial")', {
                weight: '600',
                style: 'normal'
            });
            document.fonts.add(face);
            face.load().then(() => {
                const target = document.createElement('p');
                target.id = 'affo-dynamic-font-target';
                target.textContent = 'Dynamically constructed font face';
                target.style.fontFamily = '"AFFO Capture Probe", sans-serif';
                target.style.fontWeight = '600';
                target.style.fontVariationSettings = '"wght" 450, "TEST" 0';
                document.body.appendChild(target);
                done(true);
            }, error => done(String(error)));
        `);

        await clickWhatFontToolbarButtonOnce();
        await waitForWhatFontOverlay();

        const overlayState = await driver.executeScript(`
            const host = document.getElementById('__whatfont_shadow_host');
            return {
                hasHost: !!host,
                shadowRoot: !!(host && host.shadowRoot),
                hasControl: !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control')),
                hasTip: !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_tip')),
                whatfontClassCount: host && host.shadowRoot ? host.shadowRoot.querySelectorAll('[class*="__whatfont_"]').length : 0,
                guardedControl: !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_control[data-affo-guard]')),
                guardedTip: !!(host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_tip[data-affo-guard]'))
            };
        `);

        assert.equal(overlayState.hasControl, true, 'WhatFont control should be visible after one toolbar click');
        assert.equal(overlayState.shadowRoot, true, 'WhatFont UI should be isolated in a shadow root');
        assert.equal(overlayState.hasTip, true, 'WhatFont tooltip should be initialized after one toolbar click');
        assert.ok(overlayState.whatfontClassCount >= 2, 'WhatFont should add its overlay elements to the page');
        assert.equal(overlayState.guardedControl, true, 'WhatFont control should be excluded from AFFO font application');
        assert.equal(overlayState.guardedTip, true, 'WhatFont tooltip should be excluded from AFFO font application');
    });

    it('shows a Face-off action on pinned WhatFont cards', async () => {
        await driver.executeScript(`
            const target = document.querySelector('p') || document.body;
            target.click();
        `);
        await driver.wait(async () => {
            return driver.executeScript('const host = document.getElementById("__whatfont_shadow_host"); return !!(host && host.shadowRoot && host.shadowRoot.querySelector(".__whatfont_faceoff_compare"));');
        }, 5000, 'Pinned WhatFont card should expose a Face-off action');

        const action = await driver.executeScript(`
            const host = document.getElementById('__whatfont_shadow_host');
            const link = host && host.shadowRoot && host.shadowRoot.querySelector('.__whatfont_faceoff_compare');
            const panel = link && link.closest('.__whatfont_panel');
            const rect = panel && panel.getBoundingClientRect();
            return link ? {
                text: link.textContent.trim(),
                title: link.title,
                guardedPanel: !!(panel && panel.hasAttribute('data-affo-guard')),
                shadowPanel: !!(host && host.shadowRoot && host.shadowRoot.contains(panel)),
                panelLeft: rect && rect.left,
                panelRight: rect && rect.right,
                viewportWidth: window.innerWidth
            } : null;
        `);
        assert.equal(action.text, 'Face-off');
        assert.equal(action.title, 'Compare this page font in Face-off');
        assert.equal(action.guardedPanel, true);
        assert.equal(action.shadowPanel, true);
        assert.ok(action.panelLeft >= 0, 'Pinned WhatFont panel should be inside the viewport');
        assert.ok(action.panelRight <= action.viewportWidth, 'Pinned WhatFont panel should not extend past the viewport');
    });

    it('hands a captured dynamic FontFace to Face-off', async () => {
        await driver.executeScript(`
            document.getElementById('affo-dynamic-font-target').click();
        `);
        await driver.wait(async () => {
            return driver.executeScript(`
                const host = document.getElementById('__whatfont_shadow_host');
                return !!(host && host.shadowRoot && Array.from(host.shadowRoot.querySelectorAll('.__whatfont_panel')).some(panel =>
                    panel.textContent.includes('AFFO Capture Probe')
                ));
            `);
        }, 5000, 'WhatFont should identify the dynamically constructed font family');

        // local("Arial") has no readable binary. Don't claim an axis is missing.
        await driver.wait(() => driver.executeScript(`
            const root = document.getElementById('__whatfont_shadow_host').shadowRoot;
            const panel = Array.from(root.querySelectorAll('.__whatfont_panel')).find(candidate =>
                candidate.textContent.includes('AFFO Capture Probe')
            );
            return panel?.querySelector('.__whatfont_axis_warning')?.innerText === 'Axes unverified' &&
                panel.querySelector('.__whatfont_title_text').innerText.endsWith(' - 600') &&
                panel.querySelector('.__whatfont_wght_value').innerText === '450' &&
                panel.querySelector('.__whatfont_weight_note').innerText === 'CSS font-weight 600';
        `), 5000, 'Local font axes should be marked unverified');

        await driver.executeScript(`
            const host = document.getElementById('__whatfont_shadow_host');
            const panel = Array.from(host.shadowRoot.querySelectorAll('.__whatfont_panel')).find(candidate =>
                candidate.textContent.includes('AFFO Capture Probe')
            );
            panel.querySelector('.__whatfont_faceoff_compare').click();
        `);

        const actionText = await driver.wait(async () => {
            return driver.executeScript(`
                const host = document.getElementById('__whatfont_shadow_host');
                const panel = Array.from(host.shadowRoot.querySelectorAll('.__whatfont_panel')).find(candidate =>
                    candidate.textContent.includes('AFFO Capture Probe')
                );
                const text = panel && panel.querySelector('.__whatfont_faceoff_compare').textContent.trim();
                return text === 'Opening...' || text === 'Unavailable' ? text : false;
            `);
        }, 5000, 'Captured dynamic font should complete its Face-off handoff');

        assert.equal(actionText, 'Opening...');
    });
});
