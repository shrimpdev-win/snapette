'use strict';
/* Renderer <-> Rust bridge. Same surface as the old Electron preload: api.send / api.invoke / api.on.
   Rust delivers messages by calling window.__snapette(channel, payload) in this webview. */
(() => {
  const core = window.__TAURI_INTERNALS__;
  const listeners = new Map();
  // Channels answered with raw bytes (ArrayBuffer) by dedicated commands.
  const RAW = { 'overlay:image': 'overlay_image', 'box:capture': 'box_capture', 'capture:region': 'region_capture' };

  function call(channel, args) {
    if (!core || typeof core.invoke !== 'function') return Promise.reject(new Error('Tauri bridge unavailable'));
    if (RAW[channel]) return core.invoke(RAW[channel], args[0] || {});
    // Image to the clipboard: RGBA bytes go as the raw request body, the size in headers.
    if (channel === 'clipboard:image') {
      const payload = args[0];
      if (!payload || !payload.rgba || !payload.width || !payload.height) {
        return Promise.reject(new Error('invalid clipboard image payload'));
      }
      const { rgba, width, height } = payload;
      return core.invoke('clipboard_image', new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
        headers: { 'x-width': String(width), 'x-height': String(height) },
      });
    }
    return core.invoke('ipc', { channel, args });
  }

  window.api = {
    send(channel, ...args) {
      call(channel, args).catch((err) => console.error(`[ipc] ${channel}`, err));
    },
    invoke(channel, ...args) {
      return call(channel, args);
    },
    on(channel, cb) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(cb);
      return () => {
        const set = listeners.get(channel);
        if (!set) return;
        set.delete(cb);
        if (!set.size) listeners.delete(channel);
      };
    },
  };

  window.__snapette = (channel, payload) => {
    const set = listeners.get(channel);
    if (set) for (const cb of [...set]) {
      try { cb(payload); } catch (err) { console.error(`[on] ${channel}`, err); }
    }
  };

  // Tell Rust this page can receive messages; anything queued before now is flushed.
  const ready = () => window.api.send('window:ready');
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else if (typeof queueMicrotask === 'function') queueMicrotask(ready);
  else setTimeout(ready, 0);
})();
