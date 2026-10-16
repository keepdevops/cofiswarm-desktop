// Run: node --test ccc_test/launcher/*.test.mjs
//
// The launcher must find <root>/dist/ in both shipped layouts:
//   npm package:   <root>/ccc_scripts/bin/cofiswarm-desktop.mjs  (root is two levels up)
//   dist tarball:  <root>/dist/cofiswarm-desktop.mjs             (root is one level up)
// With no binaries staged it exits on the first missing one and names the path it
// looked at, which tells us which root it resolved — without starting anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const bin = join(repo, 'ccc_scripts', 'bin');
const launcher = join(bin, 'cofiswarm-desktop.mjs');
const defaults = join(repo, 'ccc_config', 'stack-defaults.json');

// The launcher imports ./stack-ports.mjs; both ship together in every layout
// (npm: ccc_scripts/bin/, tarball: stage-dist copies them into dist/).
function copyLauncher(dir) {
  copyFileSync(launcher, join(dir, 'cofiswarm-desktop.mjs'));
  copyFileSync(join(bin, 'stack-ports.mjs'), join(dir, 'stack-ports.mjs'));
}

function missingBinaryPath(launcherDir) {
  const r = spawnSync(process.execPath, [join(launcherDir, 'cofiswarm-desktop.mjs'), '--help'], {
    encoding: 'utf8', timeout: 10000,
  });
  const m = r.stderr.match(/Missing binary: (\S+)/);
  assert.ok(m, `expected a "Missing binary" error, got exit ${r.status}:\n${r.stderr}${r.stdout}`);
  return m[1];
}

function layout(launcherRel) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cfd-root-')));
  // Only what a shipped layout has: dist/config/ (with stack-defaults.json, as
  // stage-dist writes it) and no ccc_config/ — the npm package does not ship it.
  mkdirSync(join(root, 'dist', 'config'), { recursive: true });
  copyFileSync(defaults, join(root, 'dist', 'config', 'stack-defaults.json'));
  const dir = join(root, launcherRel);
  mkdirSync(dir, { recursive: true });
  copyLauncher(dir);
  return { root, dir };
}

test('npm package layout resolves the package root two levels up', (t) => {
  const { root, dir } = layout(join('ccc_scripts', 'bin'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(missingBinaryPath(dir), join(root, 'dist', 'bin', 'proxy'));
});

test('dist tarball layout resolves the root one level up', (t) => {
  const { root, dir } = layout('dist');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(missingBinaryPath(dir), join(root, 'dist', 'bin', 'proxy'));
});

test('no dist/ anywhere fails loudly instead of guessing', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cfd-root-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'ccc_scripts', 'bin');
  mkdirSync(dir, { recursive: true });
  copyLauncher(dir);
  const r = spawnSync(process.execPath, [join(dir, 'cofiswarm-desktop.mjs'), '--help'], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(r.status, 1);
  // stack-ports.mjs is first to need dist/config/ and names every path it tried.
  assert.match(r.stderr, /cannot find dist\/config|dist\/config\/stack-defaults\.json/);
});
