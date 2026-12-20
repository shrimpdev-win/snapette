/* Short, localized descriptive color names ("Dark Blue", "진한 파랑", "深蓝色", "濃い青"). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ColorName = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const T = {
    ko: {
      hue: { red: '빨강', orange: '주황', yellow: '노랑', lime: '연두', green: '초록', teal: '청록', blue: '파랑', indigo: '남색', purple: '보라', magenta: '자주', pink: '분홍', brown: '갈색', black: '검정', white: '흰색', gray: '회색' },
      mod: { dark: '진한', light: '연한', muted: '탁한', vivid: '선명한' },
      join: (m, h) => (m ? m + ' ' + h : h),
    },
    en: {
      hue: { red: 'Red', orange: 'Orange', yellow: 'Yellow', lime: 'Lime', green: 'Green', teal: 'Teal', blue: 'Blue', indigo: 'Indigo', purple: 'Purple', magenta: 'Magenta', pink: 'Pink', brown: 'Brown', black: 'Black', white: 'White', gray: 'Gray' },
      mod: { dark: 'Dark', light: 'Light', muted: 'Muted', vivid: 'Vivid' },
      join: (m, h) => (m ? m + ' ' + h : h),
    },
    zh: {
      hue: { red: '红', orange: '橙', yellow: '黄', lime: '黄绿', green: '绿', teal: '青', blue: '蓝', indigo: '靛蓝', purple: '紫', magenta: '品红', pink: '粉', brown: '棕', black: '黑', white: '白', gray: '灰' },
      mod: { dark: '深', light: '浅', muted: '灰', vivid: '亮' },
      join: (m, h) => (m || '') + h + '色',
    },
    ja: {
      hue: { red: '赤', orange: 'オレンジ', yellow: '黄', lime: '黄緑', green: '緑', teal: '青緑', blue: '青', indigo: '藍', purple: '紫', magenta: '赤紫', pink: 'ピンク', brown: '茶', black: '黒', white: '白', gray: 'グレー' },
      mod: { dark: '濃い', light: '淡い', muted: 'くすんだ', vivid: '鮮やかな' },
      join: (m, h) => (m || '') + h,
    },
  };

  const clamp01 = (v) => {
    const n = Number(v) / 255;
    return !Number.isFinite(n) || n <= 0 ? 0 : n >= 1 ? 1 : n;
  };

  function hsl(r, g, b) {
    r = clamp01(r); g = clamp01(g); b = clamp01(b);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l, 0];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s, l, d];
  }

  /** Returns { hue, mod } keys describing the color. */
  function classify(c) {
    const [h, s, l, d] = hsl(c.r, c.g, c.b);
    if (l < 0.09) return { hue: 'black', mod: null };
    // Use chroma `d` rather than HSL `s` near white, since any channel at 255 pushes HSL `s` to 1.0.
    if (l > 0.94 && d < 0.06) return { hue: 'white', mod: null };
    if (s < 0.12 || (s < 0.2 && (l < 0.2 || l > 0.85))) {
      return { hue: 'gray', mod: l < 0.35 ? 'dark' : l > 0.7 ? 'light' : null };
    }
    let hue;
    if (h < 12 || h >= 330) hue = 'red';
    else if (h < 40) hue = 'orange';
    else if (h < 64) hue = 'yellow';
    else if (h < 90) hue = 'lime';
    else if (h < 150) hue = 'green';
    else if (h < 195) hue = 'teal';
    else if (h < 245) hue = 'blue';
    else if (h < 270) hue = 'indigo';
    else if (h < 300) hue = 'purple';
    else hue = 'magenta';

    if ((hue === 'orange' || hue === 'red' || hue === 'yellow') && l < 0.42 && s < 0.75 && h >= 8 && h < 50) hue = 'brown';
    if ((hue === 'red' || hue === 'magenta') && l > 0.72) hue = 'pink';

    let mod = null;
    if (l < 0.3) mod = 'dark';
    else if (l > 0.75) mod = 'light';
    else if (s < 0.35) mod = 'muted';
    else if (s > 0.8 && l >= 0.4 && l <= 0.65) mod = 'vivid';
    if (hue === 'brown' && mod === 'dark' && l > 0.2) mod = null;
    if (hue === 'pink' && mod === 'light') mod = l > 0.88 ? 'light' : null;
    return { hue, mod };
  }

  function name(c, lang) {
    const code = lang ? String(lang).toLowerCase().split(/[-_]/)[0] : 'en';
    const t = T[code] || T.en;
    const k = classify(c);
    return t.join(k.mod ? t.mod[k.mod] : '', t.hue[k.hue]);
  }

  return { name, classify };
});
