'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Palette = require('../src/shared/palette');
const ColorName = require('../src/shared/colorname');

const BANDS = [[27, 42, 74], [232, 115, 90], [246, 193, 119], [140, 90, 122], [78, 59, 99], [42, 33, 64]];

/** RGBA (or BGRA) image of equal-width vertical colour bands. */
function bandImage(w, h, bands, order = 'rgba') {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = bands[Math.min(bands.length - 1, Math.floor((x / w) * bands.length))];
      const i = (y * w + x) * 4;
      if (order === 'bgra') { data[i] = c[2]; data[i + 2] = c[0]; } else { data[i] = c[0]; data[i + 2] = c[2]; }
      data[i + 1] = c[1]; data[i + 3] = 255;
    }
  }
  return data;
}

const hexes = (cols) => cols.map(Palette.hex).sort();
const expected = BANDS.map(([r, g, b]) => Palette.hex({ r, g, b })).sort();

for (const algorithm of ['kmeans', 'median', 'dominant']) {
  test(`${algorithm} recovers six flat colour bands exactly`, () => {
    const img = bandImage(600, 100, BANDS);
    const samples = Palette.samplePixels(img, 600, 100, { x: 0, y: 0, w: 600, h: 100 }, 20000);
    const cols = Palette.extract(samples, { count: 6, algorithm });
    assert.deepStrictEqual(hexes(cols), expected);
    assert.strictEqual(cols.reduce((s, c) => s + c.share, 0), 100);
    for (const c of cols) assert.ok(c.share >= 15 && c.share <= 18, `share ${c.share}`);
  });
}

test('BGRA sampling matches RGBA sampling', () => {
  const rgba = Palette.samplePixels(bandImage(120, 20, BANDS), 120, 20, { x: 0, y: 0, w: 120, h: 20 }, 5000);
  const bgra = Palette.samplePixels(bandImage(120, 20, BANDS, 'bgra'), 120, 20, { x: 0, y: 0, w: 120, h: 20 }, 5000, 'bgra');
  assert.deepStrictEqual(Array.from(rgba), Array.from(bgra));
});

test('sampling respects the rect and the sample budget', () => {
  const img = bandImage(600, 100, BANDS);
  const s = Palette.samplePixels(img, 600, 100, { x: 0, y: 0, w: 100, h: 100 }, 1000);
  assert.ok(s.length / 3 <= 1300, `samples ${s.length / 3}`);
  const cols = Palette.extract(s, { count: 6 });
  assert.deepStrictEqual(cols.map(Palette.hex), ['#1B2A4A']); // only the first band is inside
  assert.strictEqual(Palette.samplePixels(img, 600, 100, { x: 700, y: 0, w: 10, h: 10 }).length, 0);
});

test('k-means is deterministic across runs', () => {
  const img = new Uint8ClampedArray(200 * 200 * 4);
  for (let i = 0; i < img.length; i += 4) { img[i] = (i * 7) % 256; img[i + 1] = (i * 13) % 256; img[i + 2] = (i * 3) % 256; img[i + 3] = 255; }
  const s = Palette.samplePixels(img, 200, 200, { x: 0, y: 0, w: 200, h: 200 }, 8000);
  assert.deepStrictEqual(Palette.extract(s, { count: 6 }), Palette.extract(s, { count: 6 }));
});

test('merge combines near-identical colours', () => {
  const cols = Palette.mergeSimilar([{ r: 100, g: 100, b: 100, count: 3 }, { r: 101, g: 100, b: 100, count: 1 }, { r: 250, g: 10, b: 10, count: 2 }]);
  assert.strictEqual(cols.length, 2);
  assert.strictEqual(cols[0].count, 4);
});

test('extract handles empty input and a single colour', () => {
  assert.deepStrictEqual(Palette.extract(new Uint8Array(0), { count: 6 }), []);
  const one = Palette.extract(new Uint8Array([10, 20, 30, 10, 20, 30]), { count: 6 });
  assert.strictEqual(one.length, 1);
  assert.strictEqual(one[0].share, 100);
});

test('formats', () => {
  const c = { r: 27, g: 42, b: 74 };
  assert.strictEqual(Palette.format(c, 'hex'), '#1B2A4A');
  assert.strictEqual(Palette.format(c, 'rgb'), 'rgb(27, 42, 74)');
  assert.strictEqual(Palette.format(c, 'hsl'), 'hsl(221, 47%, 20%)');
  assert.strictEqual(Palette.format(c, 'css', 2), '--color-3: #1B2A4A;');
  assert.strictEqual(Palette.formatAll([c, { r: 255, g: 255, b: 255 }], 'css'), ':root {\n  --color-1: #1B2A4A;\n  --color-2: #FFFFFF;\n}');
  assert.deepStrictEqual(Palette.fromHex('#e8735a'), { r: 232, g: 115, b: 90 });
  assert.strictEqual(Palette.fromHex('nope'), null);
});

test('colour names are localised', () => {
  const navy = { r: 27, g: 42, b: 74 };
  assert.strictEqual(ColorName.name(navy, 'en'), 'Dark Blue');
  assert.strictEqual(ColorName.name(navy, 'ko'), '진한 파랑');
  assert.strictEqual(ColorName.name(navy, 'zh'), '深蓝色');
  assert.strictEqual(ColorName.name(navy, 'ja'), '濃い青');
  assert.strictEqual(ColorName.name({ r: 0, g: 0, b: 0 }, 'en'), 'Black');
  assert.strictEqual(ColorName.name({ r: 128, g: 128, b: 128 }, 'ko'), '회색');
  assert.strictEqual(ColorName.name({ r: 255, g: 0, b: 0 }, 'en'), 'Vivid Red');
});

test('merge threshold: no two results closer than ΔE, freed slots refilled up to count', () => {
  // big near-white areas (like the screenshot) + six small distinct colours
  const bands = [[255, 255, 255, 30], [247, 247, 247, 25], [230, 230, 231, 15], [183, 181, 182, 6], [86, 89, 92, 5],
    [164, 220, 246, 4], [253, 226, 137, 4], [233, 159, 95, 4], [9, 8, 8, 3], [101, 51, 139, 2], [80, 150, 223, 1], [156, 65, 56, 1]];
  const px = [];
  for (const [r, g, b, n] of bands) for (let i = 0; i < n * 40; i++) px.push(r, g, b);
  const samples = new Uint8Array(px);
  const lab = (c) => Palette.rgbToLab(c.r, c.g, c.b);
  const minGap = (cs) => Math.min(...cs.flatMap((a, i) => cs.slice(i + 1).map((b) => Palette.deltaE(lab(a), lab(b)))));
  const off = Palette.extract(samples, { count: 12, merge: 0 });
  assert.ok(minGap(off) < 6, 'without merging the whites stay separate');
  for (const t of [6, 10, 20]) {
    const on = Palette.extract(samples, { count: 8, merge: t });
    assert.strictEqual(on.length, 8, `ΔE ${t} keeps 8 colours`);
    assert.ok(minGap(on) > t, `ΔE ${t}: closest pair ${minGap(on).toFixed(1)}`);
    assert.strictEqual(on.reduce((s, c) => s + c.share, 0), 100);
  }
  assert.strictEqual(Palette.mergeThreshold(true), 10);
  assert.strictEqual(Palette.mergeThreshold('x'), 0);
});

test('pathological sampling: periodic checkerboard does not alias to one colour', () => {
  const w = 400, h = 400;
  const img = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = ((x + y) & 1) ? 255 : 0;
      const i = (y * w + x) * 4;
      img[i] = v; img[i + 1] = v; img[i + 2] = v; img[i + 3] = 255;
    }
  }
  const s = Palette.samplePixels(img, w, h, { x: 0, y: 0, w, h }, 40000);
  assert.ok(s.length / 3 <= 40000);
  const cols = Palette.extract(s, { count: 2 });
  assert.deepStrictEqual(hexes(cols), ['#000000', '#FFFFFF']);
  for (const c of cols) assert.ok(c.share >= 45 && c.share <= 55, `checkerboard share ${c.share}`);
});

test('pathological sampling: extreme aspect ratios respect budget and cover both bands', () => {
  // 4000x2 horizontal strip: row 0 red, row 1 blue
  const w = 4000, h = 2;
  const horiz = new Uint8ClampedArray(w * h * 4);
  for (let x = 0; x < w; x++) {
    let i = x * 4; horiz[i] = 255; horiz[i + 3] = 255;
    i = (w + x) * 4; horiz[i + 2] = 255; horiz[i + 3] = 255;
  }
  const sh = Palette.samplePixels(horiz, w, h, { x: 0, y: 0, w, h }, 100);
  assert.ok(sh.length / 3 <= 100, `horizontal samples ${sh.length / 3}`);
  const ch = Palette.extract(sh, { count: 2 });
  assert.deepStrictEqual(hexes(ch), ['#0000FF', '#FF0000']);
  for (const c of ch) assert.ok(c.share >= 30 && c.share <= 70, `horizontal share ${c.share}`);

  // 2x4000 vertical strip: col 0 red, col 1 blue
  const vert = new Uint8ClampedArray(2 * 4000 * 4);
  for (let y = 0; y < 4000; y++) {
    let i = (y * 2) * 4; vert[i] = 255; vert[i + 3] = 255;
    i = (y * 2 + 1) * 4; vert[i + 2] = 255; vert[i + 3] = 255;
  }
  const sv = Palette.samplePixels(vert, 2, 4000, { x: 0, y: 0, w: 2, h: 4000 }, 100);
  assert.ok(sv.length / 3 <= 100, `vertical samples ${sv.length / 3}`);
  const cv = Palette.extract(sv, { count: 2 });
  assert.deepStrictEqual(hexes(cv), ['#0000FF', '#FF0000']);
});

test('sampling guards truncated buffers and invalid rects', () => {
  const shortBuf = new Uint8ClampedArray(10 * 5 * 4).fill(255);
  const s = Palette.samplePixels(shortBuf, 10, 10, { x: 0, y: 0, w: 10, h: 10 }, 100);
  assert.strictEqual(s.length, 10 * 5 * 3);
  assert.ok(s.every((v) => v === 255), 'no phantom black out-of-bounds pixels');
  assert.strictEqual(Palette.samplePixels(shortBuf, 10, 10, { x: NaN, y: 0, w: 5, h: 5 }).length, 0);
  assert.strictEqual(Palette.samplePixels(shortBuf, 0, 10, { x: 0, y: 0, w: 5, h: 5 }).length, 0);
});

test('dominant keeps distinct colours when relaxing thresholds to fill remaining slots', () => {
  const px = [];
  const add = (r, g, b, n) => { for (let i = 0; i < n; i++) px.push(r, g, b); };
  // Top two hues each span several adjacent 4-bit bins within ΔE < 4, plus three smaller distinct hues.
  add(224, 16, 16, 400); add(224, 24, 16, 390); add(224, 16, 24, 380); add(224, 24, 24, 370);
  add(16, 16, 224, 300); add(24, 16, 224, 290); add(16, 24, 224, 280);
  add(16, 200, 16, 200);
  add(220, 220, 16, 150);
  add(180, 16, 200, 100);
  const s = new Uint8Array(px);
  const dom = Palette.extract(s, { count: 7, algorithm: 'dominant' });
  const got = dom.map((c) => ColorName.classify(c).hue);
  assert.ok(got.includes('green'), `green preserved: ${got}`);
  assert.ok(got.includes('yellow'), `yellow preserved: ${got}`);
  assert.ok(got.includes('purple') || got.includes('magenta'), `purple/magenta preserved: ${got}`);
});

test('color weights: mergeSimilar and withShares handle zero/negative counts and threshold<=0 safely', () => {
  const zeroMerged = Palette.mergeSimilar([{ r: 100, g: 100, b: 100, count: 0 }, { r: 102, g: 100, b: 100, count: 0 }], 5);
  assert.strictEqual(zeroMerged.length, 1);
  assert.deepStrictEqual([zeroMerged[0].r, zeroMerged[0].g, zeroMerged[0].b], [101, 100, 100]);

  const unmerged = Palette.mergeSimilar([{ r: 10, g: 20, b: 30, count: 2 }, { r: 10, g: 20, b: 30, count: 1 }], 0);
  assert.strictEqual(unmerged.length, 2);

  const shares = Palette.withShares([
    { r: 10, g: 20, b: 30, count: 1 },
    { r: 40, g: 50, b: 60, count: 1 },
    { r: 70, g: 80, b: 90, count: 1 },
    { r: 0, g: 0, b: 0, count: -5 },
  ]);
  assert.deepStrictEqual(shares.map((c) => c.share), [34, 33, 33, 0]);
  assert.strictEqual(shares.reduce((s, c) => s + c.share, 0), 100);
});

test('representations clamp out-of-range channels, support 3-digit hex, and classify near-white accurately', () => {
  assert.strictEqual(Palette.hex({ r: -5, g: 127.6, b: 300 }), '#0080FF');
  assert.strictEqual(Palette.format({ r: -5, g: 127.6, b: 300 }, 'rgb'), 'rgb(0, 128, 255)');
  assert.deepStrictEqual(Palette.fromHex('#f0a'), { r: 255, g: 0, b: 170 });
  assert.strictEqual(Palette.fromHex(null), null);
  assert.strictEqual(Palette.formatAll([], 'css'), ':root {}');
  assert.ok(Palette.rgbToLab(300, -1, 127.5).every(Number.isFinite));

  // Near-white HSL saturation singularity: 1/255 tint must still name as White, while genuine pastel stays Pink.
  for (const rgb of [{ r: 255, g: 254, b: 254 }, { r: 254, g: 255, b: 254 }, { r: 254, g: 254, b: 255 }, { r: 255, g: 255, b: 254 }]) {
    assert.strictEqual(ColorName.name(rgb, 'en'), 'White', Palette.hex(rgb));
  }
  assert.strictEqual(ColorName.name({ r: 255, g: 232, b: 232 }, 'en'), 'Light Pink');
  assert.strictEqual(ColorName.name({ r: 27, g: 42, b: 74 }, 'ko-KR'), '진한 파랑');
  assert.strictEqual(ColorName.name({ r: 27, g: 42, b: 74 }, 'ja-JP'), '濃い青');
});
