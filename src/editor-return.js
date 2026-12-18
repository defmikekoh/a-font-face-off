// Firefox Android skips script-created history entries before the first tap.
// Start the editor with a real navigation and handle Back here.
window.addEventListener('pageshow', async () => {
    const tab = await browser.tabs.getCurrent();
    if (history.state?.opened) {
        await browser.runtime.sendMessage({ type: 'affoReturnToSource', close: true });
        return;
    }
    history.replaceState({ opened: true }, '');
    await browser.tabs.update(tab.id, { url: browser.runtime.getURL('popup.html') + location.search });
});
