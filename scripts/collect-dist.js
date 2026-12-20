'use strict';
/* Copy the Tauri build outputs into dist/: the NSIS installer and the standalone (portable) exe. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const release = path.join(root, 'src-tauri', 'target', 'release');
const dist = path.join(root, 'dist');

const nsisDir = path.join(release, 'bundle', 'nsis');
const prefix = `${pkg.productName}_${pkg.version}_`;
const installers = fs.readdirSync(nsisDir).filter((name) => name.startsWith(prefix) && name.endsWith('-setup.exe'));
if (installers.length !== 1) throw new Error(`Expected one installer for ${prefix} in ${nsisDir}, found ${installers.length}`);
const out = [
  [path.join(nsisDir, installers[0]), `Snapette Setup ${pkg.version}.exe`],
  [path.join(release, 'snapette.exe'), `Snapette ${pkg.version} (portable).exe`],
];
// Stage both inputs before replacing any published file. Only touch this release's named outputs.
fs.mkdirSync(dist, { recursive: true });
const stage = fs.mkdtempSync(path.join(dist, '.snapette-'));
const backup = path.join(stage, 'previous');
const replaced = [];
let preserveBackup = false;
try {
  for (const [from, name] of out) fs.copyFileSync(from, path.join(stage, name));
  fs.mkdirSync(backup);
  // A running portable exe can be locked on Windows. Secure both old files before publishing either new one.
  for (const [, name] of out) {
    const dest = path.join(dist, name);
    const current = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (current) {
      if (!current.isFile()) throw new Error(`Expected a release file at ${dest}`);
      fs.renameSync(dest, path.join(backup, name));
    }
  }
  for (const [, name] of out) {
    const dest = path.join(dist, name);
    fs.renameSync(path.join(stage, name), dest);
    replaced.push(dest);
    console.log(`${name}  ${(fs.statSync(dest).size / 1048576).toFixed(1)} MB`);
  }
} catch (err) {
  if (fs.existsSync(backup)) {
    try {
      for (const dest of replaced) fs.unlinkSync(dest);
      for (const name of fs.readdirSync(backup)) fs.renameSync(path.join(backup, name), path.join(dist, name));
    } catch (restoreError) {
      preserveBackup = true;
      console.error(`Could not restore the previous release. Backup: ${backup}`, restoreError);
    }
  }
  throw err;
} finally {
  if (!preserveBackup) fs.rmSync(stage, { recursive: true, force: true });
}
