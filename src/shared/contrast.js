/* WCAG 2.x contrast: relative luminance, ratio, and pass grade. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Contrast = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WHITE = Object.freeze({ r: 255, g: 255, b: 255 });
  const BLACK = Object.freeze({ r: 0, g: 0, b: 0 });

  const LIN = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  const channel = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n >= 255) return 1;
    if ((n | 0) === n) return LIN[n];
    const c = n / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };

  function luminance(c) {
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  }

  function ratio(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /** 'AAA' (≥7), 'AA' (≥4.5), 'large' (≥3: AA for large text only), 'fail'. */
  function grade(r) {
    if (r >= 7) return 'AAA';
    if (r >= 4.5) return 'AA';
    if (r >= 3) return 'large';
    return 'fail';
  }

  /** White or black, whichever reads better on `bg`. */
  function bestText(bg) {
    return ratio(bg, WHITE) >= ratio(bg, BLACK) ? WHITE : BLACK;
  }

  /** Ratio rounded down to 2 decimals, so a displayed "4.50" never overstates a 4.499 failure. */
  function display(r) {
    if (!Number.isFinite(r) || r <= 0) return '0.00';
    return (Math.floor(r * 100 + 1e-12) / 100).toFixed(2);
  }

  return { WHITE, BLACK, luminance, ratio, grade, bestText, display };
});
