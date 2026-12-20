'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const Contrast = require('../src/shared/contrast');
const Harmony = require('../src/shared/harmony');
const Formats = require('../src/shared/formats');
const Palette = require('../src/shared/palette');
const exporter = require('../src/shared/export');

const C = (hex, share = 20) => ({ ...Palette.fromHex(hex), share });

// ------------------------------------------------------------ contrast
test('WCAG ratio matches reference values', () => {
  assert.strictEqual(Contrast.ratio(Contrast.WHITE, Contrast.BLACK).toFixed(2), '21.00');
  assert.strictEqual(Contrast.ratio(C('#777777'), Contrast.WHITE).toFixed(2), '4.48');
  assert.strictEqual(Contrast.ratio(C('#767676'), Contrast.WHITE).toFixed(2), '4.54');
  assert.strictEqual(Contrast.ratio(C('#123456'), C('#123456')), 1);
  // symmetric
  assert.strictEqual(Contrast.ratio(C('#E8735A'), C('#1B2A4A')), Contrast.ratio(C('#1B2A4A'), C('#E8735A')));
});

test('WCAG grades and display never overstate', () => {
  assert.strictEqual(Contrast.grade(7), 'AAA');
  assert.strictEqual(Contrast.grade(4.5), 'AA');
  assert.strictEqual(Contrast.grade(4.49), 'large');
  assert.strictEqual(Contrast.grade(3), 'large');
  assert.strictEqual(Contrast.grade(2.99), 'fail');
  assert.strictEqual(Contrast.display(4.4999), '4.49');
  assert.deepStrictEqual(Contrast.bestText(C('#1B2A4A')), Contrast.WHITE);
  assert.deepStrictEqual(Contrast.bestText(C('#F6C177')), Contrast.BLACK);
});

// ------------------------------------------------------------ harmony
test('HSL round trip is lossless within 1 unit', () => {
  for (const hex of ['#1B2A4A', '#E8735A', '#F6C177', '#7C5CFF', '#808080', '#00FF00']) {
    const c = C(hex);
    const back = Harmony.fromHsl(Harmony.toHsl(c));
    for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(back[k] - c[k]) <= 1, `${hex} ${k}`);
  }
});

test('harmonies rotate hue as expected and keep the base colour', () => {
  const base = C('#E8735A');
  const h = Harmony.toHsl(base).h;
  const hueDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  for (const type of Harmony.TYPES) {
    const out = Harmony.generate(base, type);
    assert.ok(out.length >= 4, type);
    assert.ok(out.some((c) => Palette.hex(c) === '#E8735A'), `${type} keeps base`);
    for (const c of out) for (const k of ['r', 'g', 'b']) assert.ok(c[k] >= 0 && c[k] <= 255 && Number.isInteger(c[k]));
  }
  const comp = Harmony.generate(base, 'complementary');
  assert.ok(hueDiff(Harmony.toHsl(comp[3]).h, h + 180) < 2);
  const tri = Harmony.generate(base, 'triadic');
  assert.ok(hueDiff(Harmony.toHsl(tri[2]).h, h + 120) < 2);
  assert.ok(hueDiff(Harmony.toHsl(tri[3]).h, h + 240) < 2);
  const mono = Harmony.generate(base, 'monochromatic').map((c) => Harmony.toHsl(c).l);
  for (let i = 1; i < mono.length; i++) assert.ok(mono[i] > mono[i - 1], 'monochromatic ramps lightness');
  assert.throws(() => Harmony.generate(base, 'nope'));
});

test('monochromatic stays visible for near-black and near-white bases', () => {
  for (const hex of ['#050508', '#FAFAFA']) {
    const ls = Harmony.generate(C(hex), 'monochromatic').map((c) => Harmony.toHsl(c).l);
    assert.strictEqual(new Set(ls.map((l) => l.toFixed(2))).size, ls.length, hex);
  }
});

// ------------------------------------------------------------ formats / export
test('token names are unique and code-friendly', () => {
  const names = Formats.tokenNames([C('#1B2A4A'), C('#1C2B4B'), C('#E8735A')]);
  assert.strictEqual(new Set(names).size, 3);
  for (const n of names) assert.match(n, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.strictEqual(names[1], `${names[0]}-2`);
});

test('tailwind copy format', () => {
  const colors = [C('#1B2A4A'), C('#E8735A')];
  const all = Formats.formatAll(colors, 'tailwind');
  assert.match(all, /^@theme \{\n {2}--color-[a-z-]+: #1B2A4A;\n {2}--color-[a-z-]+: #E8735A;\n\}$/);
  assert.match(Formats.formatOne(colors, 1, 'tailwind'), /^--color-[a-z-]+: #E8735A;$/);
  assert.strictEqual(Formats.formatAll(colors, 'hex'), Palette.formatAll(colors, 'hex'));
});

test('DTCG 2025.10 exports structured sRGB values with a lossless HEX fallback', async () => {
  const colors = [C('#0080FF', 100)];
  const { palette } = JSON.parse(await exporter.build('dtcg', colors, 'Sample', 'en'));
  const token = palette[Formats.tokenNames(colors)[0]];
  assert.strictEqual(palette.$type, 'color');
  assert.deepStrictEqual(token.$value, { colorSpace: 'srgb', components: [0, 128 / 255, 1], hex: '#0080FF' });
});

test('tailwind v3 config is valid JS exporting theme.extend.colors', async () => {
  const colors = [C('#1B2A4A'), C('#E8735A')];
  const src = await exporter.build('tailwind3', colors, 'Test', 'en');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(src, sandbox);
  const values = Object.values(sandbox.module.exports.theme.extend.colors);
  assert.deepStrictEqual(values, ['#1B2A4A', '#E8735A']);
});

test('tailwind v4 and design tokens exports', async () => {
  const colors = [C('#1B2A4A', 60), C('#E8735A', 40)];
  const css = await exporter.build('tailwind4', colors, 'Test', 'en');
  assert.match(css, /@import "tailwindcss";/);
  assert.match(css, /@theme \{[\s\S]*#E8735A;[\s\S]*\}/);
  const tok = JSON.parse(await exporter.build('tokens', colors, 'Test', 'ko'));
  assert.strictEqual(tok.palette.$type, 'color');
  const entries = Object.entries(tok.palette).filter(([k]) => !k.startsWith('$'));
  assert.deepStrictEqual(entries.map(([, v]) => v.$value), ['#1B2A4A', '#E8735A']);
  await assert.rejects(() => exporter.build('nope', colors, 'x', 'en'));
  for (const f of Formats.EXPORTS) assert.ok(exporter.FORMATS.includes(f.id), f.id);
});

test('WCAG display avoids IEEE 754 off-by-0.01 drift and clamps invalid channels', () => {
  assert.strictEqual(Contrast.display(4.14), '4.14');
  assert.strictEqual(Contrast.display(1.13), '1.13');
  assert.strictEqual(Contrast.display(2.07), '2.07');
  assert.strictEqual(Contrast.display(4.49999999), '4.49');
  assert.strictEqual(Contrast.display(NaN), '0.00');
  assert.ok(Object.isFrozen(Contrast.WHITE) && Object.isFrozen(Contrast.BLACK));
  assert.strictEqual(Contrast.ratio({ r: 300, g: 300, b: 300 }, { r: -10, g: -10, b: -10 }), 21);
});

test('harmony tint and shade remain distinct for dark and light bases', () => {
  for (const hex of ['#1B2A4A', '#F6C177', '#050508', '#FAFAFA']) {
    const base = C(hex);
    for (const type of ['complementary', 'split']) {
      const out = Harmony.generate(base, type);
      const ls = (type === 'complementary' ? [out[0], out[1], out[2]] : [out[0], out[1], out[4]]).map((c) => Harmony.toHsl(c).l);
      for (let i = 0; i < ls.length; i++) {
        for (let j = i + 1; j < ls.length; j++) {
          assert.ok(Math.abs(ls[i] - ls[j]) >= 0.09, `${hex} ${type} lightnesses collided: ${ls.map((v) => v.toFixed(2))}`);
        }
      }
    }
  }
  const safe = Harmony.fromHsl({ h: NaN, s: -1, l: 0 });
  assert.ok(!Object.is(safe.r, -0) && safe.r === 0 && safe.g === 0 && safe.b === 0);
});

test('formats handle empty palettes and nullish slugs safely', () => {
  assert.strictEqual(Formats.slug(null), 'color');
  assert.strictEqual(Formats.slug(undefined), 'color');
  assert.strictEqual(Formats.formatAll([], 'tailwind'), '@theme {}');
});
