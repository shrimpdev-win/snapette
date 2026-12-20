'use strict';
const test = require('node:test');
const assert = require('node:assert');
const exporter = require('../src/shared/export');

const COLORS = [{ r: 27, g: 42, b: 74, share: 60 }, { r: 232, g: 115, b: 90, share: 40 }];

test('json export', () => {
  const j = JSON.parse(exporter.json(COLORS, 'Test', 'en'));
  assert.strictEqual(j.name, 'Test');
  assert.deepStrictEqual(j.colors.map((c) => c.hex), ['#1B2A4A', '#E8735A']);
  assert.deepStrictEqual(j.colors[0].rgb, [27, 42, 74]);
});

test('css and gpl exports', () => {
  assert.match(exporter.css(COLORS, 'Test', 'en'), /--color-1: #1B2A4A; \/\* Dark Blue · 60% \*\//);
  const gpl = exporter.gpl(COLORS, 'Test', 'ko');
  assert.ok(gpl.startsWith('GIMP Palette\nName: Test\nColumns: 2\n#\n'));
  assert.match(gpl, / 27  42  74\t진한 파랑 #1B2A4A/);
});

test('ase export is a well-formed swatch file', () => {
  const buf = Buffer.from(exporter.ase(COLORS, 'Test', 'en'));
  assert.strictEqual(buf.toString('ascii', 0, 4), 'ASEF');
  assert.strictEqual(buf.readUInt16BE(4), 1);
  assert.strictEqual(buf.readUInt32BE(8), 2);
  let o = 12;
  for (const c of COLORS) {
    assert.strictEqual(buf.readUInt16BE(o), 1);
    const len = buf.readUInt32BE(o + 2);
    const body = buf.subarray(o + 6, o + 6 + len);
    const nameLen = body.readUInt16BE(0);
    const m = 2 + nameLen * 2;
    assert.strictEqual(body.toString('ascii', m, m + 4), 'RGB ');
    assert.ok(Math.abs(body.readFloatBE(m + 4) - c.r / 255) < 1e-6);
    o += 6 + len;
  }
  assert.strictEqual(o, buf.length);
});

test('aco export has v1 and named v2 blocks (Clip Studio / Photoshop swatches)', () => {
  const buf = Buffer.from(exporter.aco(COLORS, 'Test', 'en'));
  assert.strictEqual(buf.readUInt16BE(0), 1);
  assert.strictEqual(buf.readUInt16BE(2), 2);
  assert.deepStrictEqual([buf.readUInt16BE(4), buf.readUInt16BE(6) >> 8, buf.readUInt16BE(8) >> 8, buf.readUInt16BE(10) >> 8], [0, 27, 42, 74]);
  assert.strictEqual(buf.readUInt16BE(6), 27 * 257);
  let o = 4 + 2 * 10;
  assert.strictEqual(buf.readUInt16BE(o), 2);
  assert.strictEqual(buf.readUInt16BE(o + 2), 2);
  o += 4;
  const names = [];
  for (let i = 0; i < 2; i++) {
    o += 10;
    const len = buf.readUInt32BE(o); o += 4;
    let s = '';
    for (let k = 0; k < len - 1; k++) s += String.fromCharCode(buf.readUInt16BE(o + k * 2));
    assert.strictEqual(buf.readUInt16BE(o + (len - 1) * 2), 0);
    o += len * 2;
    names.push(s);
  }
  assert.deepStrictEqual(names, ['Dark Blue #1B2A4A', 'Red #E8735A']);
  assert.strictEqual(o, buf.length);
});

test('swatch bitmap uses RGBA and share-weighted widths', () => {
  const { buf, width } = exporter.swatchBitmap(COLORS, 100, 2);
  assert.deepStrictEqual([...buf.subarray(0, 4)], [27, 42, 74, 255]);
  const at = (x) => [...buf.subarray(x * 4, x * 4 + 3)];
  assert.deepStrictEqual(at(59), [27, 42, 74]);
  assert.deepStrictEqual(at(60), [232, 115, 90]);
  assert.strictEqual(width, 100);
});

test('export interoperability: special palette names do not break JS, CSS or GPL syntax', () => {
  const vm = require('node:vm');
  const hostile = 'Hero */ Banner\nLine2\u2028Line3';

  const tw3 = exporter.tailwind3(COLORS, hostile);
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(tw3, sandbox);
  assert.deepStrictEqual(Object.values(sandbox.module.exports.theme.extend.colors), ['#1B2A4A', '#E8735A']);

  const cssOut = exporter.css(COLORS, hostile, 'en');
  assert.ok(!cssOut.split('\n')[0].includes('Hero */ Banner'), 'CSS comment breakout sanitized');
  assert.strictEqual((cssOut.match(/\/\*/g) || []).length, (cssOut.match(/\*\//g) || []).length);

  const tw4 = exporter.tailwind4(COLORS, hostile);
  assert.strictEqual((tw4.match(/\/\*/g) || []).length, (tw4.match(/\*\//g) || []).length);

  const gplLines = exporter.gpl(COLORS, hostile, 'en').trimEnd().split('\n');
  assert.strictEqual(gplLines[0], 'GIMP Palette');
  assert.ok(gplLines[1].startsWith('Name: ') && !gplLines[1].includes('\n'));
  assert.strictEqual(gplLines[2], 'Columns: 2');
  assert.strictEqual(gplLines[3], '#');
  assert.strictEqual(gplLines.length, 6);
});

test('export interoperability: missing shares, out-of-range channels, and CJK UTF-16BE swatch names', () => {
  const noShare = [{ r: 27, g: 42, b: 74 }];
  const tok = JSON.parse(exporter.tokens(noShare, 'Test', 'en'));
  assert.strictEqual(tok.palette['dark-blue'].$description, 'Dark Blue');
  assert.ok(!exporter.css(noShare, 'Test', 'en').includes('undefined'));

  const clamped = [{ r: 300, g: -5, b: 127.6, share: 100 }];
  const j = JSON.parse(exporter.json(clamped, null, 'en'));
  assert.strictEqual(j.name, '');
  assert.deepStrictEqual(j.colors[0].rgb, [255, 0, 128]);
  assert.strictEqual(j.colors[0].hex, '#FF0080');

  const acoBuf = Buffer.from(exporter.aco(clamped, 'Test', 'ko'));
  assert.strictEqual(acoBuf.readUInt16BE(6), 65535);
  assert.strictEqual(acoBuf.readUInt16BE(8), 0);
  assert.strictEqual(acoBuf.readUInt16BE(10), 128 * 257);

  const aseBuf = Buffer.from(exporter.ase(COLORS, 'Test', 'ko'));
  const len0 = aseBuf.readUInt32BE(14);
  const body0 = aseBuf.subarray(18, 18 + len0);
  const nameLen = body0.readUInt16BE(0);
  let decoded = '';
  for (let i = 0; i < nameLen - 1; i++) decoded += String.fromCharCode(body0.readUInt16BE(2 + i * 2));
  assert.strictEqual(decoded, '진한 파랑 #1B2A4A');
});

test('swatchBitmap handles negative/zero shares, cumulative rounding, all rows, and empty inputs', () => {
  const neg = exporter.swatchBitmap([{ r: 255, g: 0, b: 0, share: 50 }, { r: 0, g: 0, b: 255, share: -10 }], 51, 3);
  const px = (b, w, x, y) => [...b.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
  assert.deepStrictEqual(px(neg.buf, 51, 0, 0), [255, 0, 0, 255]);
  assert.deepStrictEqual(px(neg.buf, 51, 50, 0), [0, 0, 255, 255]);
  assert.deepStrictEqual(px(neg.buf, 51, 50, 2), [0, 0, 255, 255]);

  // Empty palette and invalid sizes do not throw
  assert.strictEqual(exporter.swatchBitmap([], 10, 2).buf.length, 80);
  assert.strictEqual(exporter.swatchBitmap(COLORS, 0, 10).buf.length, 0);
});

test('all FORMATS are exposed as named exports including dtcg and png', () => {
  for (const id of exporter.FORMATS) {
    assert.strictEqual(typeof exporter[id], 'function', `expected named export for ${id}`);
  }
  const dtcg = JSON.parse(exporter.dtcg(COLORS, 'Test', 'en'));
  assert.strictEqual(dtcg.palette['dark-blue'].$value.colorSpace, 'srgb');
  assert.strictEqual(dtcg.palette['dark-blue'].$value.hex, '#1B2A4A');
});
