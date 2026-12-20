'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('release collection selects the exact version and preserves existing files on missing inputs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapette-dist-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const release = path.join(root, 'src-tauri', 'target', 'release');
  const nsis = path.join(release, 'bundle', 'nsis');
  const dist = path.join(root, 'dist');
  const script = path.join(root, 'scripts', 'collect-dist.js');
  for (const dir of [nsis, dist, path.dirname(script)]) fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'collect-dist.js'), script);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ productName: 'Snapette', version: '0.1.1' }));
  const installer = path.join(dist, 'Snapette Setup 0.1.1.exe');
  fs.writeFileSync(installer, 'previous installer');
  fs.writeFileSync(path.join(dist, 'notes.txt'), 'keep');
  fs.writeFileSync(path.join(nsis, 'Snapette_0.1.10_x64-setup.exe'), 'wrong version');
  const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8' });

  assert.notEqual(run().status, 0);
  fs.writeFileSync(path.join(nsis, 'Snapette_0.1.1_x64-setup.exe'), 'installer');
  assert.notEqual(run().status, 0); // Portable build is still missing.
  assert.equal(fs.readFileSync(installer, 'utf8'), 'previous installer');
  fs.writeFileSync(path.join(release, 'snapette.exe'), 'portable');
  const portable = path.join(dist, 'Snapette 0.1.1 (portable).exe');
  fs.mkdirSync(portable); // The second destination cannot be replaced.
  assert.notEqual(run().status, 0);
  assert.equal(fs.readFileSync(installer, 'utf8'), 'previous installer');
  fs.rmdirSync(portable);
  const built = run();
  assert.equal(built.status, 0, built.stderr);
  assert.equal(fs.readFileSync(installer, 'utf8'), 'installer');
  assert.equal(fs.readFileSync(portable, 'utf8'), 'portable');
  assert.equal(fs.readFileSync(path.join(dist, 'notes.txt'), 'utf8'), 'keep');
});
