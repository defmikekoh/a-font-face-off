// Runs before first paint: Firefox Android and explicit extension tabs fill
// their viewport. Chromium Android's native popup sizes itself to its content,
// so it needs a definite height to avoid collapsing the flex preview region.
(function () {
  'use strict';
  if (!/Android/i.test(navigator.userAgent)) return;
  document.documentElement.classList.add('affo-mobile');
  const background = browser.runtime.getManifest().background;
  const isChromiumPanel = background && background.service_worker &&
    !new URLSearchParams(location.search).has('sourceTabId');
  if (!isChromiumPanel) return;

  const root = document.documentElement;
  root.classList.add('affo-popup-panel');
  if (/EdgA\//i.test(navigator.userAgent)) {
    root.classList.add('affo-edge-panel');
    return;
  }

  // Vivaldi sizes the native window from its contents. Its initial viewport
  // is only 320px wide, so use the available screen as the sizing input.
  function sizePanel() {
    const { availWidth, availHeight } = window.screen;
    root.style.setProperty('--panel-width', Math.min(480, availWidth - 24) + 'px');
    root.style.setProperty('--panel-height', Math.min(600, Math.floor(availHeight * 0.68)) + 'px');
  }
  sizePanel();
  window.addEventListener('resize', sizePanel);
})();
