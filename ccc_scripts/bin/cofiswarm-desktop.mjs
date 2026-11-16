#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, copyFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { slotsDir as defaultSlotsDir, stackPort } from './stack-ports.mjs';

const SUPPORTED = { darwin: ['arm64'], linux: ['arm64', 'x64'] };
const { platform, arch } = process;
if (!SUPPORTED[platform]?.includes(arch)) {
  console.error(
    `[cofiswarm-desktop] Unsupported platform: ${platform}-${arch}. ` +
    `Supported: macOS (arm64) and Linux (x64, arm64).`
  );
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
// Two shipped layouts: the dist tarball puts this file at <root>/dist/ (root is one
// level up); the npm package and the repo keep it at <root>/ccc_scripts/bin/ (two up).
// One-up is checked first so a stray dist/ above an extracted tarball is never chosen.
const rootCandidates = [resolve(here, '..'), resolve(here, '..', '..')];
const pkgRoot = rootCandidates.find((r) => existsSync(join(r, 'dist', 'config')));
if (!pkgRoot) {
  console.error(
    `[cofiswarm-desktop] cannot find dist/config under ${rootCandidates.join(' or ')}\n` +
    `Try reinstalling: npm i -g @keepdevops/cofiswarm-desktop`
  );
  process.exit(1);
}
const dist = join(pkgRoot, 'dist');
const binDir = join(dist, 'bin');
const proxyBin = join(binDir, 'proxy');
const coordBin = join(binDir, 'coordinator');
const webDir = join(dist, 'web');
const pythonDir = join(dist, 'python');
const venvPy = join(pythonDir, '.venv', 'bin', 'python');
const pyAvailable = existsSync(venvPy);

// `cofiswarm-desktop activate <key>` used to live here. The runtime license gate has been
// removed — the stack starts unconditionally. Tell anyone still running the old
// command what happened instead of failing with "unknown option".
if (process.argv[2] === 'activate') {
  console.log('[cofiswarm-desktop] licensing has been removed — no activation is needed; just run: cofiswarm-desktop');
  process.exit(0);
}

for (const p of [proxyBin, coordBin]) {
  if (!existsSync(p)) {
    console.error(
      `[cofiswarm-desktop] Missing binary: ${p}\n` +
      `Try reinstalling: npm i -g @keepdevops/cofiswarm-desktop`
    );
    process.exit(1);
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help) { printHelp(); process.exit(0); }

// Bind host. The license type used to choose this (desktop→loopback,
// server→0.0.0.0); with the gate removed the default is loopback, matching the
// old unlicensed behaviour. This is deliberately NOT 0.0.0.0: the proxy and
// coordinator have no authentication in front of them, so defaulting to all
// interfaces would silently expose the stack to the LAN. Opt in explicitly.
const bindHost = process.env.MATRIX_BIND_HOST || '127.0.0.1';
console.log(`[cofiswarm-desktop] network binding ${bindHost}`
  + (bindHost === '127.0.0.1' ? ' (loopback only — set MATRIX_BIND_HOST=0.0.0.0 to expose)' : ''));

const proxyPort = stackPort('MATRIX_PROXY_PORT', args.port);
const coordPort = stackPort('MATRIX_COORDINATOR_PORT', args['coordinator-port']);
const uiPort = stackPort('MATRIX_UI_PORT', args['ui-port']);
const orchPort = stackPort('ORCH_SIDECAR_PORT', args['orchestrate-port']);
const ragPort = stackPort('RAG_INGEST_PORT', args['rag-port']);
const ragEmbedder = String(args['rag-embedder'] ?? process.env.RAG_INGEST_EMBEDDER ?? 'mlx');

const configPath = resolveConfig(args, pkgRoot);
console.log(`[cofiswarm-desktop] config:      ${configPath}`);

// Stage a writable runtime working dir; the C++ proxy treats it as the project
// root (via MATRIX_PROJECT_ROOT, set below) and reads/writes swarm-config.json,
// config/coordinator.json, agent_logs/ and logs/ there — keeping runtime state
// out of the (possibly read-only) install tree.
const runDir = join(homedir(), '.matrix', 'run');
const slotsDir = defaultSlotsDir();
mkdirSync(runDir, { recursive: true });
mkdirSync(join(runDir, 'logs'), { recursive: true });
mkdirSync(join(runDir, 'agent_logs'), { recursive: true });
mkdirSync(join(runDir, 'config'), { recursive: true });
mkdirSync(slotsDir, { recursive: true });
// The run-dir copy holds roster edits saved by Launch, so a later start must not
// overwrite it. Naming a config or profile is the explicit way to replace it.
const runConfig = join(runDir, 'swarm-config.json');
if (args.config || args.profile || !existsSync(runConfig)) {
  copyFileSync(configPath, runConfig);
} else {
  console.log(`[cofiswarm-desktop] keeping saved roster: ${runConfig}`);
}
// coordinator.json ships in dist/config/; stage it so the proxy's configure +
// port-write paths resolve it under the run dir.
const coordJson = join(dist, 'config', 'coordinator.json');
if (existsSync(coordJson)) copyFileSync(coordJson, join(runDir, 'config', 'coordinator.json'));

const env = {
  ...process.env,
  MATRIX_PROXY_PORT: String(proxyPort),
  MATRIX_COORDINATOR_PORT: String(coordPort),
  MATRIX_ACTIVE_CONFIG: join(runDir, 'matrix-active-config.json'),
  MATRIX_PROJECT_ROOT: runDir,               // proxy reads/writes swarm-config.json, config/, agent_logs/ here
  MATRIX_SLOTS_DIR: slotsDir,
  MATRIX_BIND_HOST: bindHost,                // loopback unless explicitly overridden
  // Glue so the C++ services reach the Python sidecars:
  MLX_COORD_PORT: String(orchPort),          // proxy → orchestrate sidecar (/api/orchestrate*)
  ORCH_SIDECAR_PORT: String(orchPort),       // orchestrate sidecar's own port
  RAG_INGEST_PORT: String(ragPort),
  RAG_INGEST_EMBEDDER: ragEmbedder,
  RAG_EMBED_URL: `http://127.0.0.1:${ragPort}/embed`, // coordinator query embedding
};

// detached: own process group, so a terminal Ctrl-C reaches only this launcher,
// which must ask the proxy to reap its servers before the proxy is stopped.
console.log(`[cofiswarm-desktop] coordinator: http://127.0.0.1:${coordPort}`);
const coordinator = spawn(coordBin, ['--config', join(runDir, 'swarm-config.json')], {
  cwd: runDir, env, stdio: 'inherit', detached: true,
});

console.log(`[cofiswarm-desktop] proxy:       http://127.0.0.1:${proxyPort}`);
const proxy = spawn(proxyBin, [], { cwd: runDir, env, stdio: 'inherit', detached: true });

// Optional Python sidecars: orchestrate modes (:3003) + RAG embed/index (:8001).
// Launched only when the bundled venv is present; otherwise the app runs C++-only.
const pyChildren = [];
if (pyAvailable) {
  console.log(`[cofiswarm-desktop] orchestrate: http://127.0.0.1:${orchPort} (python)`);
  const orchestrate = spawn(
    venvPy, ['-m', 'orchestration.orchestrate.sidecar', '--port', String(orchPort)],
    { cwd: pythonDir, env, stdio: 'inherit' },
  );
  console.log(`[cofiswarm-desktop] rag-ingest:  http://127.0.0.1:${ragPort} (python, embedder=${ragEmbedder})`);
  const ragIngest = spawn(
    venvPy, ['scripts/rag-ingest-server.py', '--embedder', ragEmbedder],
    { cwd: pythonDir, env, stdio: 'inherit' },
  );
  pyChildren.push(['orchestrate', orchestrate], ['rag-ingest', ragIngest]);
} else {
  console.warn(
    '[cofiswarm-desktop] Python venv not found (dist/python/.venv) — orchestrate modes + RAG disabled.\n' +
    '         Needs Python >= 3.11 (stock macOS python3 is 3.9: brew install python@3.12). Enable: ' +
      // tarball layout ships dist/install.sh; the npm package ships postinstall.mjs
      (existsSync(join(pkgRoot, 'dist', 'install.sh'))
        ? `cd ${join(pkgRoot, 'dist')} && bash install.sh`
        : `node ${join(pkgRoot, 'ccc_scripts', 'postinstall.mjs')}`),
  );
}

const ui = startUiServer(webDir, uiPort, bindHost);
console.log(`[cofiswarm-desktop] UI:          http://localhost:${uiPort}`);

let shuttingDown = false;
const shutdown = async (sig) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[cofiswarm-desktop] received ${sig}, shutting down`);
  // The proxy's servers (llama-server etc.) and the coordinator it respawns on
  // configure are detached from us; only the proxy can stop them.
  if (proxy.exitCode === null && proxy.signalCode === null) {
    try {
      await fetch(`http://127.0.0.1:${proxyPort}/api/shutdown-swarm`,
        { method: 'POST', signal: AbortSignal.timeout(10000) });
    } catch (err) {
      console.error(`[cofiswarm-desktop] shutdown-swarm failed, model servers may still be running: ${err.message}`);
    }
  }
  for (const c of [coordinator, proxy, ...pyChildren.map(([, c]) => c)]) {
    try { c.kill('SIGTERM'); } catch (err) { console.error(`[cofiswarm-desktop] failed to stop child: ${err.message}`); }
  }
  try { ui.close(); } catch (err) { console.error(`[cofiswarm-desktop] failed to close UI server: ${err.message}`); }
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Closing the terminal: the detached services no longer get the HUP themselves.
process.on('SIGHUP', () => shutdown('SIGHUP'));

// C++ services are critical. The proxy's exit shuts the app down. The coordinator
// is replaced by the proxy on every configure (kill by port, respawn detached), so
// its exit is fatal only if nothing is answering on its port shortly after.
proxy.on('exit', (code, signal) => {
  console.error(`[cofiswarm-desktop] proxy exited with code ${code}${signal ? ` (${signal})` : ''}`);
  shutdown('proxy-exit');
});
coordinator.on('exit', async (code, signal) => {
  if (shuttingDown) return;
  console.warn(`[cofiswarm-desktop] coordinator exited with code ${code}${signal ? ` (${signal})` : ''} — waiting for the proxy's replacement`);
  if (await coordinatorAnswers(15000)) {
    console.log('[cofiswarm-desktop] coordinator replaced by the proxy — continuing');
  } else {
    console.error(`[cofiswarm-desktop] no coordinator on :${coordPort} after 15 s`);
    shutdown('coordinator-exit');
  }
});

async function coordinatorAnswers(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${coordPort}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
      last = `HTTP ${r.status}`;
    } catch (err) {
      last = err.message;  // expected while the replacement starts; reported below if it never does
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error(`[cofiswarm-desktop] coordinator health: ${last}`);
  return false;
}
// Python sidecars are optional — log their exit but keep the app running.
for (const [name, child] of pyChildren) {
  child.on('exit', (code) => {
    console.warn(`[cofiswarm-desktop] ${name} (python) exited with code ${code} — that feature is now disabled`);
  });
}

// ── helpers ──────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const known = new Set([
    'port', 'coordinator-port', 'ui-port', 'orchestrate-port', 'rag-port', 'rag-embedder',
    'profile', 'config',
  ]);
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { out.help = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (!known.has(key)) {
        console.error(`[cofiswarm-desktop] unknown option: ${a} (see --help)`);
        process.exit(1);
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else {
      console.error(`[cofiswarm-desktop] unknown argument: ${a} (see --help)`);
      process.exit(1);
    }
  }
  return out;
}

function resolveConfig(args, pkgRoot) {
  if (args.profile) {
    const bundled = join(pkgRoot, 'dist/config', `${args.profile}.json`);
    if (!existsSync(bundled)) {
      console.error(`[cofiswarm-desktop] no bundled config dist/config/${args.profile}.json`);
      process.exit(1);
    }
  }
  const candidates = [
    args.config,
    args.profile && join(pkgRoot, 'dist/config', `${args.profile}.json`),
    join(process.cwd(), 'matrix.config.json'),
    join(homedir(), '.matrix', 'config.json'),
    join(pkgRoot, 'dist/config/default.json'),
  ].filter(Boolean);

  for (const c of candidates) {
    if (existsSync(c)) return resolve(c);
  }
  console.error('[cofiswarm-desktop] no config found and no bundled default');
  process.exit(1);
}

function startUiServer(root, port, host) {
  const mime = {
    '.html': 'text/html', '.js': 'application/javascript',
    '.css': 'text/css',   '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png',
    '.ico': 'image/x-icon', '.map': 'application/json',
  };
  const server = createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const safe = url.replace(/\.\./g, '');
    let file = join(root, safe === '/' ? 'index.html' : safe);
    if (!existsSync(file)) file = join(root, 'index.html'); // SPA fallback
    try {
      const body = readFileSync(file);
      const ext = file.slice(file.lastIndexOf('.'));
      res.setHeader('Content-Type', mime[ext] || 'application/octet-stream');
      res.end(body);
    } catch (err) {
      console.error('[cofiswarm-desktop] ui server error serving', file, err);
      res.statusCode = 500;
      res.end('Internal Server Error');
    }
  });
  server.listen(port, host);
  return server;
}

function printHelp() {
  console.log(`cofiswarm-desktop — run the Cofiswarm Desktop UI + proxy + coordinator stack

Usage:
  cofiswarm-desktop [options]      Start the stack in the foreground; Ctrl-C stops it

Options:
  --port <n>              Proxy port (env MATRIX_PROXY_PORT)
  --coordinator-port <n>  Coordinator port (env MATRIX_COORDINATOR_PORT)
  --ui-port <n>           UI HTTP port (env MATRIX_UI_PORT)
  --orchestrate-port <n>  Python orchestrate sidecar port (env ORCH_SIDECAR_PORT)
  --rag-port <n>          Python rag-ingest sidecar port (env RAG_INGEST_PORT)
  --rag-embedder <name>   RAG embedder: mlx (default) | hash (env RAG_INGEST_EMBEDDER)
  --profile <name>        Bundled config: dist/config/<name>.json (default)
  --config <path>         Path to a custom swarm-config.json
  -h, --help              Show this help

Config resolution order:
  --config  >  --profile  >  ./matrix.config.json
            >  ~/.matrix/config.json  >  bundled default
`);
}
