'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'src');
const LANGS = ['ko', 'en', 'zh', 'ja'];
const dicts = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(fs.readFileSync(path.join(DIR, 'shared', 'locales', `${l}.json`), 'utf8'))]));
const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',');

test('every locale has exactly the same keys as English', () => {
  const en = Object.keys(dicts.en).sort();
  for (const l of LANGS) assert.deepStrictEqual(Object.keys(dicts[l]).sort(), en, `${l} keys differ`);
});

test('placeholders match English in every locale', () => {
  for (const l of LANGS) {
    for (const [k, v] of Object.entries(dicts.en)) {
      assert.strictEqual(placeholders(dicts[l][k]), placeholders(v), `${l}:${k}`);
      assert.ok(dicts[l][k].trim().length > 0, `${l}:${k} empty`);
    }
  }
});

test('every key used in the source exists in the locales', () => {
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(js|html|rs)$/.test(e.name)) files.push(p);
  });
  walk(DIR);
  walk(path.join(__dirname, '..', 'src-tauri', 'src'));
  const used = new Set();
  const patterns = [/data-i18n(?:-title|-placeholder)?="([\w.]+)"/g, /\bt\(\s*'([\w.]+)'/g, /I18N\.t\(\s*'([\w.]+)'/g,
    // Rust: t(app, "key"), tv(app, "key", ...), item("id", "key", ...)
    /tv?\(\s*&?\w+,\s*"([\w.]+)"/g, /item\("\w+",\s*"([\w.]+)"/g, /show_window\([^)]*"([\w]+\.title)"/g];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const re of patterns) for (const m of src.matchAll(re)) used.add(m[1]);
  }
  // keys built dynamically in code
  for (const k of ['source.drag', 'source.box', 'source.reextract', 'shortcut.drag', 'shortcut.box', 'shortcut.reextract',
    'overlay.guideTitle', 'overlay.guideBody', 'overlay.guideBoxTitle', 'overlay.guideBoxBody', 'overlay.guideScreenTitle', 'overlay.guideScreenBody']) used.add(k);
  const missing = [...used].filter((k) => !(k in dicts.en));
  assert.deepStrictEqual(missing, []);
});
