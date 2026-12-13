/* global importScripts, AFFOPageFontUtils */
// One scan owns this worker and submits one binary at a time.
importScripts('vendor/brotli/decode.js', 'font-face-utils.js', 'page-font-utils.js');
globalThis.onmessage = async ({ data }) => {
  const metadata = await AFFOPageFontUtils.buildFontBinaryAxisDefinition(data);
  globalThis.postMessage(AFFOPageFontUtils.hasVerifiedAxes(metadata) ? metadata : null);
};
