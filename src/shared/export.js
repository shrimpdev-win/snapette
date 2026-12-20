/* Palette file writers (Tailwind, design tokens, CSS, JSON, GIMP .gpl, Adobe .ase, swatch bitmap).
   Runs in the renderer and under Node tests; returns a string or a Uint8Array. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./palette'), require('./colorname'), require('./formats'));
  else root.Exporter = factory(root.Palette, root.ColorName, root.Formats);
})(typeof self !== 'undefined' ? self : this, function (Palette, ColorName, Formats) {
  'use strict';

  const clampByte = (v) => {
    const n = Number(v);
    return !Number.isFinite(n) || n <= 0 ? 0 : n >= 255 ? 255 : Math.round(n);
  };
  const cleanLine = (s) => String(s == null ? '' : s).replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  const cleanCssComment = (s) => cleanLine(s).replace(/\*\//g, '* /');
  const shareNote = (c, lang) => {
    const label = ColorName.name(c, lang);
    return Number.isFinite(c.share) ? `${label} · ${c.share}%` : label;
  };

  /** Tailwind CSS v4: `@theme` block in a CSS file. */
  function tailwind4(colors, name) {
    return `/* ${cleanCssComment(name)} — Tailwind CSS v4 */\n@import "tailwindcss";\n\n${Formats.formatAll(colors, 'tailwind')}\n`;
  }

  /** Tailwind CSS v3: tailwind.config.js `theme.extend.colors`. */
  function tailwind3(colors, name) {
    const names = Formats.tokenNames(colors);
    const lines = colors.map((c, i) => `        '${names[i]}': '${Palette.hex(c)}',`);
    return `// ${cleanLine(name)} — Tailwind CSS v3\n/** @type {import('tailwindcss').Config} */\nmodule.exports = {\n  theme: {\n    extend: {\n      colors: {\n${lines.join('\n')}\n      },\n    },\n  },\n};\n`;
  }

  /** The legacy token export uses HEX strings. DTCG 2025.10 uses a structured color value. */
  function tokens(colors, name, lang, valueOf = Palette.hex) {
    const names = Formats.tokenNames(colors);
    const group = { $type: 'color', $description: name == null ? '' : String(name) };
    colors.forEach((c, i) => {
      group[names[i]] = { $value: valueOf(c), $description: shareNote(c, lang) };
    });
    return JSON.stringify({ palette: group }, null, 2) + '\n';
  }

  function json(colors, name, lang) {
    return JSON.stringify({
      name: name == null ? '' : String(name),
      createdAt: new Date().toISOString(),
      colors: colors.map((c) => ({
        name: ColorName.name(c, lang),
        hex: Palette.hex(c),
        rgb: [clampByte(c.r), clampByte(c.g), clampByte(c.b)],
        hsl: Palette.hsl(c),
        share: c.share,
      })),
    }, null, 2) + '\n';
  }

  function css(colors, name, lang) {
    const lines = colors.map((c, i) => `  --color-${i + 1}: ${Palette.hex(c)}; /* ${cleanCssComment(shareNote(c, lang))} */`);
    const body = lines.length ? `\n${lines.join('\n')}\n` : '';
    return `/* ${cleanCssComment(name)} */\n:root {${body}}\n`;
  }

  function gpl(colors, name, lang) {
    const pad = (v) => String(clampByte(v)).padStart(3, ' ');
    const lines = colors.map((c) => `${pad(c.r)} ${pad(c.g)} ${pad(c.b)}\t${cleanLine(ColorName.name(c, lang))} ${Palette.hex(c)}`);
    const cols = Math.min(256, colors.length);
    return `GIMP Palette\nName: ${cleanLine(name)}\nColumns: ${cols}\n#\n${lines.length ? lines.join('\n') + '\n' : ''}`;
  }

  /** Adobe Swatch Exchange (big-endian binary). */
  function ase(colors, name, lang) {
    const blocks = colors.map((c) => {
      const label = `${ColorName.name(c, lang)} ${Palette.hex(c)}`;
      const nameLen = label.length + 1; // UTF-16 code units incl. terminator
      return { r: clampByte(c.r), g: clampByte(c.g), b: clampByte(c.b), label, nameLen, len: 2 + nameLen * 2 + 4 + 12 + 2 };
    });
    const total = 12 + blocks.reduce((s, b) => s + 6 + b.len, 0);
    const out = new Uint8Array(total);
    const v = new DataView(out.buffer);
    const ascii = (s, o) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
    ascii('ASEF', 0);
    v.setUint16(4, 1);
    v.setUint16(6, 0);
    v.setUint32(8, blocks.length);
    let o = 12;
    for (const b of blocks) {
      v.setUint16(o, 0x0001); v.setUint32(o + 2, b.len); o += 6;
      v.setUint16(o, b.nameLen); o += 2;
      for (let i = 0; i < b.label.length; i++) { v.setUint16(o, b.label.charCodeAt(i)); o += 2; }
      v.setUint16(o, 0); o += 2;
      ascii('RGB ', o); o += 4;
      v.setFloat32(o, b.r / 255); o += 4;
      v.setFloat32(o, b.g / 255); o += 4;
      v.setFloat32(o, b.b / 255); o += 4;
      v.setUint16(o, 2); o += 2; // normal (non-global, non-spot)
    }
    return out;
  }

  /**
   * Photoshop colour swatches (.aco): a version 1 block followed by a version 2 block with names.
   * Clip Studio Paint imports this in Color Set palette > Import color set (or by dropping the file on the palette).
   */
  function aco(colors, name, lang) {
    const labels = colors.map((c) => `${ColorName.name(c, lang)} ${Palette.hex(c)}`);
    const v1 = 4 + colors.length * 10;
    const v2 = 4 + labels.reduce((s, l) => s + 10 + 4 + (l.length + 1) * 2, 0);
    const out = new Uint8Array(v1 + v2);
    const v = new DataView(out.buffer);
    let o = 0;
    const color = (c) => {
      v.setUint16(o, 0); // colour space 0 = RGB
      v.setUint16(o + 2, clampByte(c.r) * 257);
      v.setUint16(o + 4, clampByte(c.g) * 257);
      v.setUint16(o + 6, clampByte(c.b) * 257);
      v.setUint16(o + 8, 0);
      o += 10;
    };
    v.setUint16(o, 1); v.setUint16(o + 2, colors.length); o += 4;
    colors.forEach(color);
    v.setUint16(o, 2); v.setUint16(o + 2, colors.length); o += 4;
    colors.forEach((c, i) => {
      color(c);
      const l = labels[i];
      v.setUint32(o, l.length + 1); o += 4; // UTF-16 code units incl. terminator
      for (let k = 0; k < l.length; k++) { v.setUint16(o, l.charCodeAt(k)); o += 2; }
      v.setUint16(o, 0); o += 2;
    });
    return out;
  }

  /** Swatch strip as a raw RGBA bitmap; widths follow each colour's share. */
  function swatchBitmap(colors, width = 1200, height = 240) {
    const w = Math.max(0, Math.floor(Number(width) || 0));
    const h = Math.max(0, Math.floor(Number(height) || 0));
    const buf = new Uint8ClampedArray(w * h * 4);
    if (!colors.length || !w || !h) return { buf, width: w, height: h };
    const weight = (c) => (Number.isFinite(c.share) && c.share > 0 ? c.share : 1);
    const total = colors.reduce((s, c) => s + weight(c), 0);
    const rowBytes = w * 4;
    let x = 0, cum = 0;
    colors.forEach((c, i) => {
      cum += weight(c);
      const nextX = i === colors.length - 1 ? w : Math.min(w, Math.round((cum / total) * w));
      const r = clampByte(c.r), g = clampByte(c.g), b = clampByte(c.b);
      for (let xx = x; xx < nextX; xx++) {
        const p = xx * 4;
        buf[p] = r; buf[p + 1] = g; buf[p + 2] = b; buf[p + 3] = 255;
      }
      x = Math.max(x, nextX);
    });
    const row0 = buf.subarray(0, rowBytes);
    for (let yy = 1; yy < h; yy++) buf.set(row0, yy * rowBytes);
    return { buf, width: w, height: h };
  }

  /** PNG via an OffscreenCanvas (renderer only). */
  async function png(colors) {
    const { buf, width, height } = swatchBitmap(colors);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').putImageData(new ImageData(buf, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  }

  function dtcg(colors, name, lang) {
    return tokens(colors, name, lang, (c) => ({
      colorSpace: 'srgb',
      components: [c.r, c.g, c.b].map((v) => clampByte(v) / 255),
      hex: Palette.hex(c),
    }));
  }

  const WRITERS = { aco, json, css, tailwind4, tailwind3, tokens, dtcg, gpl, ase, png };

  /** Always async so PNG and the text formats share one call shape. */
  async function build(format, colors, name, lang) {
    const fn = WRITERS[format];
    if (!fn) throw new Error(`unknown export format: ${format}`);
    return fn(colors, name, lang);
  }

  return { build, aco, json, css, tailwind4, tailwind3, tokens, dtcg, gpl, ase, png, swatchBitmap, FORMATS: Object.keys(WRITERS) };
});
