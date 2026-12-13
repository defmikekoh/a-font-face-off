const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openPopup, closePopup, popupExec } = require('./selenium-helper');

// A two-glyph test WOFF2 made with FontBuilder. Its only drawing is a triangle for A.
const source = 'data:font/woff2;base64,d09GMgABAAAAAAFAAAoAAAAAAtwAAAD3AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAoYNgE2AiQDBgsGAAQgBYFPByYbPgIArgrsBv1XkMdpQYuPsMt8iId/x373bcMluiTxEMWsSenUyCEVCIX8y4Q3S6XzE4CouhB2C/jflscPCUcPHqfYXZLzhjiw3Q2nOw90usNzIyOmnt6kH+V0FF+qFNQANtpgy1buqyyS+3wDAPpAQkanLNCp6ENRBLYq9SoBIIGCQEY1oAAiN1yeLzzugUDwsy5bVv/l/Ae/Ne5pb4E0kiJLIJihYzqyYCERAIBIR1gQSLIACQAAtR4ECAWeSY3ColEDqtc9sih1Qq1Bz6TZJIteS6iu7Uu2/C8VSy0r02f23Hv3Yce9R5/eXKuM6IM3PZGk6KkhAAA=';
const css = ['One', 'Two', 'Three', 'Four', 'Five'].map(name =>
    `@font-face { font-family: "Probe${name}"; src: url("${source}"); }`).join('\n');

test('evicts old popup blobs, keeps shared page faces, and reloads retired families', async () => {
    const { driver, profileDir } = await setup();
    const popup = script => popupExec(driver, script);
    try {
        const host = await driver.executeScript('return location.hostname');
        await openPopup(driver);
        await popup(`return browser.storage.local.set({
            affoCustomFontsCss: ${JSON.stringify(css)},
            affoFontFaceOnlyDomains: [${JSON.stringify(host)}],
            affoSubstackRoulette: false
        }).then(() => true)`);
        await closePopup(driver);
        await driver.navigate().refresh();
        await driver.executeScript(`
            document.body.innerHTML = '<p style="font-family:Arial">AAA</p><p style="font-family:Verdana">AAA</p>';
            window.siteFace = new FontFace('ProbeOne', 'url("${source}")');
            document.fonts.add(window.siteFace);
        `);
        await openPopup(driver);
        const preview = await popup(`return (async () => {
            const select = name => loadFont('line', name, { suppressImmediateApply: true, suppressImmediateSave: true });
            const node = name => document.getElementById('affo-custom-font-' + name);
            await select('ProbeOne');
            const url = node('ProbeOne').textContent.match(/blob:[^"]+/)[0];
            for (const name of ['ProbeTwo', 'ProbeThree', 'ProbeFour']) await select(name);
            const removed = !node('ProbeOne') && !getEffectiveFontDefinition('ProbeOne').fontFaceRule;
            const revoked = await fetch(url).then(() => false, () => true);
            await select('ProbeOne');
            return { removed, revoked, restored: !!node('ProbeOne'), retained: !!node('ProbeFour') };
        })()`);
        assert.deepEqual(preview, { removed: true, revoked: true, restored: true, retained: true });
        const apply = names => {
            const lineChange = names.map((fontName, i) => ({source: ['Arial', 'Verdana'][i], target: {fontName}}));
            return popup(`return getActiveOrigin().then(key => browser.storage.local.set({
                affoApplyMap: { [key]: { lineChange: ${JSON.stringify(lineChange)} } }
            })).then(() => true)`);
        };
        const count = name => driver.executeScript(`
            return [...document.fonts].filter(face => face.family === arguments[0] &&
                face !== window.siteFace && face.status === 'loaded').length`, name);
        await apply(['ProbeOne', 'ProbeOne']);
        await driver.wait(async () => await count('ProbeOne') === 1, 8000);
        await apply(['ProbeTwo', 'ProbeOne']);
        await driver.wait(async () => await count('ProbeTwo') === 1, 8000);
        await driver.sleep(1300);
        assert.equal(await count('ProbeOne'), 1);
        await apply(['ProbeTwo']);
        await driver.wait(async () => await count('ProbeOne') === 0, 8000);
        assert.equal(await driver.executeScript('return document.fonts.has(window.siteFace)'), true);
        await apply(['ProbeOne']);
        await driver.wait(async () => await count('ProbeOne') === 1, 8000);
    } finally {
        await teardown(driver, profileDir);
    }
});
