'use strict';
/* Live preview extraction off the UI thread. It runs the exact same sampling and algorithm as the
   final result, so the preview for a selection always equals the result for that selection. */
importScripts('../shared/palette.js');

let img = null;

self.onmessage = (e) => {
  const m = e.data;
  if (!m) return;
  if (m.type === 'image') { img = m.rgba ? m : null; return; }
  if (m.type === 'extract') {
    if (!img || (m.token != null && img.token != null && m.token !== img.token)) {
      self.postMessage({ id: m.id, token: m.token, colors: [], stale: true });
      return;
    }
    try {
      const samples = self.Palette.samplePixels(img.rgba, img.width, img.height, m.rect, m.max);
      self.postMessage({ id: m.id, token: m.token, colors: self.Palette.extract(samples, m.opts) });
    } catch (err) {
      self.postMessage({ id: m.id, token: m.token, colors: [], error: String(err) });
    }
  }
};
