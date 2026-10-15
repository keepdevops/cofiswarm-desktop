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
const launcher = join(repo, 'ccc_scripts', 'bin', 'cofiswarm-desktop.mjs');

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
  mkdirSync(join(root, 'dist', 'config'), { recursive: true });
  const dir = join(root, launcherRel);
  mkdirSync(dir, { recursive: true });
  copyFileSync(launcher, join(dir, 'cofiswarm-desktop.mjs'));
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
  copyFileSync(launcher, join(dir, 'cofiswarm-desktop.mjs'));
  const r = spawnSync(process.execPath, [join(dir, 'cofiswarm-desktop.mjs'), '--help'], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot find dist\/config/);
});
