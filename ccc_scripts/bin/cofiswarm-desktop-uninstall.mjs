#!/usr/bin/env node
// Uninstalls @keepdevops/cofiswarm-desktop:
//   1. Stops any running Cofiswarm Desktop processes (proxy, coordinator, UI server)
//   2. Removes runtime data under ~/.matrix/ and /tmp/matrix-*
//   3. Unloads the legacy launchd agent (macOS only)
//   4. Runs: npm uninstall -g [--prefix <the prefix it was installed into>] @keepdevops/cofiswarm-desktop
//
// Only this package's processes are stopped: a port's listener is signalled when
// its command line runs from this package (or is the cofiswarm-desktop launcher).
// Clients of those ports (a browser on the UI) and other programs are left alone.

import { existsSync, rmSync, unlinkSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, platform } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { STACK_PORTS, activeConfigPath, slotsDir, stackPort } from './stack-ports.mjs';

const args = parseArgs(process.argv.slice(2));
if (args.help) { printHelp(); process.exit(0); }

const DRY = args['dry-run'];
const YES = args.yes || args.y;
const KEEP_DATA = args['keep-data'];

// ── paths ─────────────────────────────────────────────────────────────────

const PKG_NAME = '@keepdevops/cofiswarm-desktop';
const here = dirname(fileURLToPath(import.meta.url));
// npm/repo: <root>/ccc_scripts/bin/ ; tarball: <root>/dist/ (same rule as the launcher)
const pkgRoot = [resolve(here, '..'), resolve(here, '..', '..')]
  .find((r) => existsSync(join(r, 'dist', 'config'))) ?? resolve(here, '..', '..');
// An npm install lives at <prefix>/lib/node_modules/@keepdevops/cofiswarm-desktop. Uninstall
// from that prefix: a plain `npm uninstall -g` targets npm's default one and, for an
// install made with --prefix (the EACCES workaround), removes nothing.
const npmTail = `${sep}lib${sep}node_modules${sep}@keepdevops${sep}cofiswarm-desktop`;
const npmPrefix = pkgRoot.endsWith(npmTail) ? pkgRoot.slice(0, -npmTail.length) : null;
const npmArgs = ['uninstall', '-g', ...(npmPrefix ? ['--prefix', npmPrefix] : []), PKG_NAME];

const matrixHome    = join(homedir(), '.matrix');
const tmpConfig     = activeConfigPath();
const tmpSlots      = slotsDir();
const launchdAgent  = join(homedir(), 'Library', 'LaunchAgents', 'com.ccccc.swarm-dashboard.plist');

const PORTS = STACK_PORTS.map(([name, , label]) => ({ port: stackPort(name), label }));

// This package's binaries only: never a bare name or another product's tree.
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PROCESS_PATTERNS = ['proxy', 'coordinator'].map((b) => `^${escapeRe(join(pkgRoot, 'dist', 'bin', b))}( |$)`);

// ── plan ──────────────────────────────────────────────────────────────────

console.log('\ncofiswarm-desktop-uninstall — what will be removed:\n');

const sections = [];

sections.push({
  title: 'Running processes',
  items: [
    ...PORTS.map(({ port, label }) => `${label} on :${port} (if running)`),
  ],
});

if (!KEEP_DATA) {
  const dataPaths = [matrixHome, tmpConfig, tmpSlots].filter(existsSync);
  if (dataPaths.length) {
    sections.push({ title: 'Runtime data', items: dataPaths });
  } else {
    sections.push({ title: 'Runtime data', items: ['(none found)'] });
  }
}

if (platform() === 'darwin' && existsSync(launchdAgent)) {
  sections.push({ title: 'launchd agent', items: [launchdAgent] });
}

sections.push({ title: 'npm package', items: [npmPrefix
  ? `npm ${npmArgs.join(' ')}`
  : `(not an npm install: ${pkgRoot} stays; delete it yourself)`] });

for (const { title, items } of sections) {
  console.log(`  ${title}:`);
  for (const item of items) console.log(`    • ${item}`);
}

if (DRY) {
  console.log('\n[dry-run] no changes made.');
  process.exit(0);
}

if (!YES) {
  const ok = await confirm('\nProceed? [y/N] ');
  if (!ok) { console.log('Aborted.'); process.exit(0); }
}

console.log('');

// ── 1. stop processes ─────────────────────────────────────────────────────

for (const { port, label } of PORTS) {
  const pids = [];
  for (const pid of pidsOnPort(port)) {
    const cmd = commandOf(pid);
    if (isOurs(cmd)) pids.push(pid);
    else log(`  leaving PID ${pid} (${cmd || 'unknown command'}) on :${port} — not started by Cofiswarm Desktop`);
  }
  if (!pids.length) { log(`  (no Cofiswarm Desktop process on :${port})`); continue; }
  process.stdout.write(`  stopping ${label} on :${port} (PID ${pids.join(', ')})… `);
  killPids(pids);
  const still = pidsOnPort(port).filter((pid) => pids.includes(pid));
  if (still.length) {
    process.stdout.write('still alive, force-killing… ');
    killPids(still, 'SIGKILL');
  }
  console.log('done');
}

for (const pattern of PROCESS_PATTERNS) {
  const r = spawnSync('pkill', ['-f', pattern], { stdio: 'pipe' });
  if (r.status === 0) log(`  killed processes matching: ${pattern}`);
}

// ── 2. runtime data ───────────────────────────────────────────────────────

if (!KEEP_DATA) {
  for (const p of [matrixHome, tmpConfig, tmpSlots]) {
    if (!existsSync(p)) continue;
    process.stdout.write(`  removing ${p}… `);
    rmSync(p, { recursive: true, force: true });
    console.log('done');
  }
} else {
  log('  skipping runtime data (--keep-data)');
}

// ── 3. launchd agent (macOS) ──────────────────────────────────────────────

if (platform() === 'darwin' && existsSync(launchdAgent)) {
  process.stdout.write(`  unloading launchd agent… `);
  spawnSync('launchctl', ['unload', launchdAgent], { stdio: 'pipe' });
  rmSync(launchdAgent, { force: true });
  console.log('done');
}

// ── 4. npm uninstall ──────────────────────────────────────────────────────

// A tarball or checkout was never installed by npm: a plain `npm uninstall -g`
// here would remove some other install of this package instead.
if (!npmPrefix) {
  console.log(`\n  not an npm install: delete ${pkgRoot} yourself to remove the files.`);
  console.log('\nCofiswarm Desktop processes and runtime data removed.\n');
  process.exit(0);
}
console.log(`\n  running: npm ${npmArgs.join(' ')}`);
const r = spawnSync('npm', npmArgs, { stdio: 'inherit' });
if (r.error) console.error('\n  cannot run npm:', r.error);
if (r.status !== 0) {
  console.error('\n  npm uninstall failed (exit code ' + (r.status ?? r.signal) + ')');
  console.error(`  Run manually: npm ${npmArgs.join(' ')}`);
  process.exit(r.status || 1);
}
// npm exits 0 for a package that is not in the prefix it looked at: check.
if (npmPrefix && existsSync(pkgRoot)) {
  console.error(`\n  ${PKG_NAME} is still installed at ${pkgRoot}`);
  console.error(`  Run manually: npm ${npmArgs.join(' ')}`);
  process.exit(1);
}

console.log('\nCofiswarm Desktop uninstalled successfully.\n');

// ── helpers ───────────────────────────────────────────────────────────────

// Listeners only: a bare `lsof -ti :PORT` also returns every client, such as a
// browser tab on the UI.
function pidsOnPort(port) {
  const r = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { stdio: 'pipe' });
  if (r.error) console.error(`  cannot run lsof for :${port}:`, r.error);
  if (r.status !== 0 || !r.stdout) return [];
  return [...new Set(r.stdout.toString().trim().split('\n').filter(Boolean))];
}

function commandOf(pid) {
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { stdio: 'pipe' });
  if (r.error) console.error(`  cannot run ps for PID ${pid}:`, r.error);
  return r.status === 0 && r.stdout ? r.stdout.toString().trim() : '';
}

// Started from this package (binaries, venv sidecars) or the launcher itself.
function isOurs(cmd) {
  return cmd.includes(pkgRoot + sep) || /(^|[\s/])cofiswarm-desktop(\.mjs)?(\s|$)/.test(cmd);
}

function killPids(pids, signal = 'SIGTERM') {
  spawnSync('kill', [signal === 'SIGKILL' ? '-9' : '-15', ...pids], { stdio: 'pipe' });
  if (signal === 'SIGTERM') {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) { /* spin */ }
  }
}

function log(msg) { console.log(msg); }

async function confirm(prompt) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(prompt, answer => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'y');
    });
  });
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { out.help = true; continue; }
    if (a === '-y') { out.yes = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    }
  }
  return out;
}

function printHelp() {
  console.log(`cofiswarm-desktop-uninstall — remove @keepdevops/cofiswarm-desktop and its runtime data

Usage:
  cofiswarm-desktop-uninstall [options]

Options:
  --yes, -y      Skip confirmation prompts
  --keep-data    Don't remove ~/.matrix/ or /tmp/matrix-* runtime files
  --dry-run      Show what would be removed without making any changes
  -h, --help     Show this help

What is removed:
  • Running proxy, coordinator, and UI server processes
  • ~/.matrix/run/, ~/.matrix/slots/ (runtime state and logs)
  • ~/.matrix/config.json (user config, only if present)
  • ${activeConfigPath()} and ${slotsDir()} (if present)
  • Legacy launchd agent com.ccccc.swarm-dashboard (macOS, if installed)
  • The npm package itself via: npm uninstall -g @keepdevops/cofiswarm-desktop
`);
}
