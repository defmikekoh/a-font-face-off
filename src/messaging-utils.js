(function(root) {
  'use strict';

  if (root.AFFOMessaging) return;

  var PORT_ERROR_RE = /(Receiving end does not exist|The message port closed before|moved into back\/forward cache)/;

  function getErrorMessage(error) {
    return error && error.message ? error.message : String(error || '');
  }

  function isNoReceiverError(error) {
    return PORT_ERROR_RE.test(getErrorMessage(error));
  }

  function wrapPortError(error, fallbackMessage) {
    if (isNoReceiverError(error) && fallbackMessage) {
      return new Error(fallbackMessage);
    }
    if (error instanceof Error) return error;
    return new Error(getErrorMessage(error));
  }

  function ignoreNoReceiver(error) {
    if (!isNoReceiverError(error)) {
      return Promise.reject(error);
    }
  }

  function delay(ms) {
    return new Promise(function(resolve) {
      setTimeout(resolve, ms);
    });
  }

  async function getBackgroundPageWindow(browserApi) {
    try {
      if (browserApi.runtime && typeof browserApi.runtime.getBackgroundPage === 'function') {
        return await browserApi.runtime.getBackgroundPage();
      }
    } catch (_) {}

    try {
      if (browserApi.extension && typeof browserApi.extension.getBackgroundPage === 'function') {
        return browserApi.extension.getBackgroundPage();
      }
    } catch (_) {}

    return null;
  }

  async function sendRuntimeMessage(browserApi, message, options) {
    options = options || {};

    if (options.directFirst && options.directHandlerName) {
      var bg = await getBackgroundPageWindow(browserApi);
      var handler = bg && bg[options.directHandlerName];
      if (typeof handler === 'function') {
        return handler(message, null);
      }
    }

    var retryMs = options.retryMs || 0;
    var retryDelayMs = options.retryDelayMs || 100;
    var deadline = Date.now() + retryMs;

    for (;;) {
      try {
        return await browserApi.runtime.sendMessage(message);
      } catch (error) {
        if (options.ignoreNoReceiver && isNoReceiverError(error)) {
          return undefined;
        }
        if (!retryMs || !isNoReceiverError(error) || Date.now() >= deadline) {
          throw wrapPortError(error, options.noReceiverMessage);
        }
        await delay(retryDelayMs);
      }
    }
  }

  async function sendTabMessage(browserApi, tabId, message, options) {
    options = options || {};
    try {
      return await browserApi.tabs.sendMessage(tabId, message, options.sendOptions);
    } catch (error) {
      if (options.ignoreNoReceiver && isNoReceiverError(error)) {
        return undefined;
      }
      throw wrapPortError(error, options.noReceiverMessage);
    }
  }

  // Shared MV3 injection: keep the returned values convenient for callers,
  // but surface Firefox's per-frame execution errors instead of treating them
  // as an empty successful result.
  async function executeScript(browserApi, details) {
    const results = await browserApi.scripting.executeScript(details);
    return results.map(function(item) {
      if (Object.prototype.hasOwnProperty.call(item, 'error')) {
        throw new Error(getErrorMessage(item.error));
      }
      return item.result;
    });
  }

  // Chromium runtime messages use JSON serialization, which drops ArrayBuffers.
  // Keep cache/runtime binaries native and encode only the message response.
  function encodeBinaryResponse(response) {
    if (!response || !response.ok || !response.binary) return response;
    var bytes = new Uint8Array(response.data);
    var chunks = [];
    for (var offset = 0; offset < bytes.length; offset += 32768) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + 32768)));
    }
    return Object.assign({}, response, { data: btoa(chunks.join('')), encoding: 'base64' });
  }

  function decodeBinaryResponseData(data) {
    if (typeof data === 'string') {
      if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(data).buffer;
      var binary = atob(data);
      var bytes = new Uint8Array(binary.length);
      for (var index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      return bytes.buffer;
    }
    if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') return data;
    if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    return new Uint8Array(data || []).buffer;
  }

  // One request per port. Closing a popup or detaching a card cancels
  // outstanding work even if no response can be delivered to the caller.
  function inspectFont(message, onProgress) {
    const port = browser.runtime.connect({ name: 'affo-inspection' });
    let cancel;
    const promise = new Promise((resolve, reject) => {
      function finish(value, error) {
        if (!cancel) return;
        cancel = null;
        port.disconnect();
        if (error) reject(new Error(error));
        else resolve(value);
      }
      cancel = message.type === 'affoScanCustomFonts'
        ? () => port.postMessage({ type: 'affoStopCustomFontScan' })
        : () => finish(null);
      port.onMessage.addListener(reply => {
        if (cancel && reply.progress) onProgress?.(reply.progress);
        else finish(reply.result, reply.error);
      });
      port.onDisconnect.addListener(() => finish(null, 'Inspection disconnected'));
      port.postMessage(message);
    });
    return { promise, cancel: () => cancel?.() };
  }

  root.AFFOMessaging = {
    inspectFont,
    executeScript: executeScript,
    encodeBinaryResponse: encodeBinaryResponse,
    decodeBinaryResponseData: decodeBinaryResponseData,
    PORT_ERROR_RE: PORT_ERROR_RE,
    getBackgroundPageWindow: getBackgroundPageWindow,
    ignoreNoReceiver: ignoreNoReceiver,
    isNoReceiverError: isNoReceiverError,
    sendRuntimeMessage: sendRuntimeMessage,
    sendTabMessage: sendTabMessage,
    wrapPortError: wrapPortError
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
