#!/usr/bin/env node
// Post-install: ready the bundled C++ binaries + Python sidecar venv.
//
// This product is distributed as a SELF-CONTAINED tarball (built via
// ccc_scripts/build-dist.sh) that already contains the platform binaries under
// dist/bin/. There is no GitHub Release download: if the binaries are absent
// (e.g. a source checkout before `npm run build:bin`) we warn but never fail the
// install, mirroring the unsupported-platform handling below.
//
// Skipped when:
//   - MATRIX_SKIP_POSTINSTALL=1
//   - running on an unsupported platform

import { existsSync, chmodSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { macosUpgradeNeeded } from './bin/macos-floor.mjs';

// The sidecar requirements resolve on Python >= 3.11 only (numpy 2.4.x;
// aiohttp 3.14 needs 3.10). Stock macOS `python3` is the Command Line Tools
// 3.9, so a bare `python3` is not good enough: probe for a new enough one.
// Declared up here: setupPythonVenv() runs at top level below, before any
// const further down the module is initialised.
const MIN_PY = [3, 11];
const PY_CANDIDATES = ['python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11'];

if (process.env.MATRIX_SKIP_POSTINSTALL === '1') {
  console.log('[cofiswarm-desktop postinstall] skipped (MATRIX_SKIP_POSTINSTALL=1)');
  process.exit(0);
}

const SUPPORTED = { darwin: ['arm64'], linux: ['arm64', 'x64'] };
const { platform, arch } = process;
if (!SUPPORTED[platform]?.includes(arch)) {
  console.warn(
    `[cofiswarm-desktop postinstall] Unsupported platform ${platform}-${arch}. ` +
    `The CLI will refuse to run.`
  );
  process.exit(0);
}

// Never fail the install; the CLI refuses with the same message.
const upgrade = macosUpgradeNeeded();
if (upgrade) {
  console.warn(`[cofiswarm-desktop postinstall] ${upgrade}`);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');

const target = `${platform}-${arch}`;
const distBin = join(pkgRoot, 'dist', 'bin');
const proxyPath = join(distBin, 'proxy');
const coordPath = join(distBin, 'coordinator');

if (!existsSync(proxyPath) || !existsSync(coordPath)) {
  console.warn(
    `[cofiswarm-desktop postinstall] C++ binaries not found under dist/bin/ (${target}).\n` +
    `  This product ships prebuilt in the distributive tarball (ccc_scripts/build-dist.sh).\n` +
    `  From a source checkout, build them with: npm run build:bin\n` +
    `  Set MATRIX_SKIP_POSTINSTALL=1 to silence this message.`
  );
  process.exit(0);
}

// Binaries present (from the tarball or a local build) — ensure they are
// executable, then set up the Python sidecar venv.
for (const p of [proxyPath, coordPath]) chmodSync(p, 0o755);
console.log(`[cofiswarm-desktop postinstall] binaries present for ${target}`);
setupPythonVenv(pkgRoot);

// ── helpers ──────────────────────────────────────────────────────────────────

// "major.minor" of an interpreter, or null if it cannot be run.
function pyVersion(cmd) {
  const r = spawnSync(cmd, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function newEnough(ver) {
  const [maj, min] = (ver || '0.0').split('.').map(Number);
  return maj > MIN_PY[0] || (maj === MIN_PY[0] && min >= MIN_PY[1]);
}

// First candidate on PATH that is new enough; throws naming what was found.
function findPython() {
  const seen = [];
  for (const cmd of PY_CANDIDATES) {
    const ver = pyVersion(cmd);
    if (ver && newEnough(ver)) return { cmd, ver };
    if (ver) seen.push(`${cmd} ${ver}`);
  }
  throw new Error(
    `Python >= ${MIN_PY.join('.')} not found on PATH` +
    (seen.length ? ` (found: ${seen.join(', ')})` : ' (no python3 at all)')
  );
}

// Set up the bundled Python sidecars' venv (orchestrate :3003 + rag-ingest :8001).
// Idempotent (reuses a .venv on a new enough Python) and graceful — never fails
// the install; the CLI runs C++-only if the venv is absent.
function setupPythonVenv(root) {
  const pyDir = join(root, 'dist', 'python');
  const reqs = join(pyDir, 'requirements.txt');
  if (!existsSync(reqs)) return; // no Python bundle staged — nothing to do
  const venv = join(pyDir, '.venv');
  const venvPy = join(venv, 'bin', 'python');
  const min = MIN_PY.join('.');
  try {
    // A venv left by an earlier install on too old a Python (e.g. the CLT 3.9)
    // can never take the requirements: rebuild it rather than fail forever.
    if (existsSync(venvPy)) {
      const ver = pyVersion(venvPy);
      if (!newEnough(ver)) {
        console.log(`[cofiswarm-desktop postinstall] existing venv is Python ${ver || 'unrunnable'} (< ${min}) — rebuilding it`);
        rmSync(venv, { recursive: true, force: true });
      }
    }
    if (!existsSync(venvPy)) {
      const py = findPython();
      console.log(`[cofiswarm-desktop postinstall] creating Python venv for sidecars (${py.cmd} ${py.ver})…`);
      const v = spawnSync(py.cmd, ['-m', 'venv', venv], { stdio: 'inherit' });
      if (v.status !== 0) throw new Error(`${py.cmd} -m venv failed`);
    }
    // `python3 -m venv` seeds pip/setuptools from the host Python's ensurepip,
    // which can be years old and carry known CVEs. Upgrade them on every run
    // (not only at creation) so an existing venv is brought up to date too.
    console.log('[cofiswarm-desktop postinstall] upgrading pip + setuptools in the venv…');
    const up = spawnSync(venvPy, ['-m', 'pip', 'install', '-q', '--upgrade', 'pip', 'setuptools'], { stdio: 'inherit' });
    if (up.status !== 0) throw new Error('pip/setuptools upgrade failed');
    console.log('[cofiswarm-desktop postinstall] installing Python sidecar deps (mlx, aiohttp, …)…');
    const pip = spawnSync(venvPy, ['-m', 'pip', 'install', '-q', '-r', reqs], { stdio: 'inherit' });
    if (pip.status !== 0) throw new Error('pip install failed');
    console.log('[cofiswarm-desktop postinstall] Python sidecars ready');
  } catch (err) {
    console.warn(
      `[cofiswarm-desktop postinstall] Python sidecar setup skipped: ${err.message}\n` +
      `  Orchestrate modes + RAG will be disabled (they need Python >= ${min}).\n` +
      `  Install one (macOS: brew install python@3.12; Linux: your package manager), then re-run:\n` +
      `    node ${join(root, 'ccc_scripts', 'postinstall.mjs')}`
    );
  }
}
