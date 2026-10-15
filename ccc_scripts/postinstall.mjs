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

import { existsSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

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

// Set up the bundled Python sidecars' venv (orchestrate :3003 + rag-ingest :8001).
// Idempotent (skips when .venv already exists) and graceful — never fails the
// install; the CLI runs C++-only if the venv is absent.
function setupPythonVenv(root) {
  const pyDir = join(root, 'dist', 'python');
  const reqs = join(pyDir, 'requirements.txt');
  if (!existsSync(reqs)) return; // no Python bundle staged — nothing to do
  const venv = join(pyDir, '.venv');
  const venvPy = join(venv, 'bin', 'python');
  try {
    if (!existsSync(venvPy)) {
      console.log('[cofiswarm-desktop postinstall] creating Python venv for sidecars…');
      const v = spawnSync('python3', ['-m', 'venv', venv], { stdio: 'inherit' });
      if (v.status !== 0) throw new Error('python3 -m venv failed (is Python 3 installed?)');
    }
    console.log('[cofiswarm-desktop postinstall] installing Python sidecar deps (mlx, aiohttp, …)…');
    const pip = spawnSync(venvPy, ['-m', 'pip', 'install', '-q', '-r', reqs], { stdio: 'inherit' });
    if (pip.status !== 0) throw new Error('pip install failed');
    console.log('[cofiswarm-desktop postinstall] Python sidecars ready');
  } catch (err) {
    console.warn(
      `[cofiswarm-desktop postinstall] Python sidecar setup skipped: ${err.message}\n` +
      `  Orchestrate modes + RAG will be disabled (they need macOS/arm64 + Python 3).\n` +
      `  Retry: cd dist/python && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`
    );
  }
}
