/* Copy formats (incl. Tailwind) and design-token naming, shared by main and renderers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./palette'), require('./colorname'));
  else root.Formats = factory(root.Palette, root.ColorName);
})(typeof self !== 'undefined' ? self : this, function (Palette, ColorName) {
  'use strict';

  const COPY = ['hex', 'rgb', 'hsl', 'css', 'tailwind'];
  const LABEL = { hex: 'HEX', rgb: 'RGB', hsl: 'HSL', css: 'CSS', tailwind: 'Tailwind' };

  /** File export formats; labels come from i18n key `export.fmt.<id>`. */
  const EXPORTS = [
    { id: 'aco', ext: 'aco' },
    { id: 'tailwind4', ext: 'css' },
    { id: 'tailwind3', ext: 'js' },
    { id: 'tokens', ext: 'json', suffix: '.tokens' },
    { id: 'dtcg', ext: 'json', suffix: '.dtcg.tokens' },
    { id: 'css', ext: 'css' },
    { id: 'json', ext: 'json' },
    { id: 'ase', ext: 'ase' },
    { id: 'gpl', ext: 'gpl' },
    { id: 'png', ext: 'png' },
  ];

  const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'color';

  /** Stable, code-friendly names from English colour names: dark-blue, dark-blue-2, ... */
  function tokenNames(colors) {
    const seen = Object.create(null);
    return colors.map((c) => {
      const base = slug(ColorName.name(c, 'en'));
      seen[base] = (seen[base] || 0) + 1;
      return seen[base] > 1 ? `${base}-${seen[base]}` : base;
    });
  }

  function formatOne(colors, i, fmt) {
    const c = colors[i];
    if (fmt === 'tailwind') return `--color-${tokenNames(colors)[i]}: ${Palette.hex(c)};`;
    return Palette.format(c, fmt, i);
  }

  function formatAll(colors, fmt) {
    if (fmt === 'tailwind') {
      if (!colors.length) return '@theme {}';
      const names = tokenNames(colors);
      return '@theme {\n' + colors.map((c, i) => `  --color-${names[i]}: ${Palette.hex(c)};`).join('\n') + '\n}';
    }
    return Palette.formatAll(colors, fmt);
  }

  /** Short value shown under a chip. */
  function chipValue(c, fmt, i, names) {
    if (fmt === 'tailwind') return names ? names[i] : Palette.hex(c);
    if (fmt === 'css') return Palette.hex(c);
    return Palette.format(c, fmt, i);
  }

  return { COPY, LABEL, EXPORTS, slug, tokenNames, formatOne, formatAll, chipValue };
});
