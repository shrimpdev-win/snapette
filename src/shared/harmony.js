/* Colour-harmony suggestions from a base colour (HSL wheel rotations and lightness steps). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Harmony = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TYPES = ['complementary', 'analogous', 'triadic', 'split', 'tetradic', 'monochromatic'];

  const clampByte = (v) => {
    const n = Number(v);
    return !Number.isFinite(n) || n <= 0 ? 0 : n >= 255 ? 255 : Math.round(n);
  };

  function toHsl(c) {
    const r = clampByte(c.r) / 255, g = clampByte(c.g) / 255, b = clampByte(c.b) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return { h: h * 60, s, l };
  }

  function fromHsl({ h, s, l }) {
    h = Number.isFinite(h) ? ((h % 360) + 360) % 360 : 0;
    s = Number.isFinite(s) ? Math.max(0, Math.min(1, s)) : 0;
    l = Number.isFinite(l) ? Math.max(0, Math.min(1, l)) : 0;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return { r: clampByte(f(0) * 255), g: clampByte(f(8) * 255), b: clampByte(f(4) * 255) };
  }

  const rot = (hsl, deg) => ({ ...hsl, h: hsl.h + deg });
  const light = (hsl, dl) => ({ ...hsl, l: Math.max(0.06, Math.min(0.94, hsl.l + dl)) });
  // Lighter/darker step that stays inside the visible range without colliding when both are used.
  const tint = (hsl) => light(hsl, hsl.l > 0.84 ? -0.4 : 0.2);
  const shade = (hsl) => light(hsl, hsl.l < 0.16 ? 0.4 : -0.2);

  /** Hue offsets (degrees) of each generated colour; used to draw the wheel. */
  const OFFSETS = {
    complementary: [0, 0, 0, 180, 180],
    analogous: [-30, -15, 0, 15, 30],
    triadic: [0, 0, 120, 240, 240],
    split: [0, 0, 150, 210, 0],
    tetradic: [0, 90, 180, 270],
    monochromatic: [0, 0, 0, 0, 0],
  };

  function generate(base, type) {
    const b = toHsl(base);
    let list;
    switch (type) {
      case 'complementary': list = [shade(b), b, tint(b), rot(b, 180), tint(rot(b, 180))]; break;
      case 'analogous': list = [rot(b, -30), rot(b, -15), b, rot(b, 15), rot(b, 30)]; break;
      case 'triadic': list = [b, tint(b), rot(b, 120), rot(b, 240), tint(rot(b, 240))]; break;
      case 'split': list = [b, tint(b), rot(b, 150), rot(b, 210), shade(b)]; break;
      case 'tetradic': list = [b, rot(b, 90), rot(b, 180), rot(b, 270)]; break;
      case 'monochromatic': {
        const steps = [-0.3, -0.15, 0, 0.15, 0.3];
        // Shift the whole ramp so it stays within 8%..92% lightness.
        const lo = b.l + steps[0], hi = b.l + steps[4];
        const shift = lo < 0.08 ? 0.08 - lo : hi > 0.92 ? 0.92 - hi : 0;
        list = steps.map((s) => ({ ...b, l: b.l + s + shift }));
        // The step closest to the base becomes the base itself (it is within half a step, so order holds).
        let near = 0;
        list.forEach((x, i) => { if (Math.abs(x.l - b.l) < Math.abs(list[near].l - b.l)) near = i; });
        list[near] = b;
        break;
      }
      default: throw new Error(`unknown harmony type: ${type}`);
    }
    return list.map((x) => (x === b ? { r: clampByte(base.r), g: clampByte(base.g), b: clampByte(base.b) } : fromHsl(x)));
  }

  return { TYPES, OFFSETS, generate, toHsl, fromHsl };
});
