// Launcher argument parsing, config resolution and help, shared by the stack
// start and `cofiswarm-desktop models` so both pick the same roster.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function parseArgs(argv) {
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

export function resolveConfig(args, pkgRoot) {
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

/**
 * The RAG sidecar's embedder: --rag-embedder, else RAG_INGEST_EMBEDDER, else
 * per platform, as brewctl picks it (lifecycle/_env.py): `mlx` on macOS (Apple
 * Silicon is the only macOS this runs on), `llama` on Linux. MLX loads lazily,
 * so `mlx` on Linux would start and then fail on the first embed: it becomes
 * `llama`, loudly. `llama` needs the embedding server (embed-server.mjs).
 */
export function pickRagEmbedder(args, env, platform) {
  const chosen = String(args['rag-embedder'] ?? env.RAG_INGEST_EMBEDDER ?? (platform === 'darwin' ? 'mlx' : 'llama'));
  if (chosen === 'mlx' && platform !== 'darwin') {
    console.error(`[cofiswarm-desktop] RAG embedder 'mlx' needs Apple Silicon macOS (this host is ${platform}); using 'llama'`);
    return 'llama';
  }
  return chosen;
}

/** The writable run copy of the roster: Launch saves edits here. */
export function runRosterPath() {
  return join(homedir(), '.matrix', 'run', 'swarm-config.json');
}

/**
 * The roster the next start uses. The run copy holds roster edits saved by
 * Launch, so it wins unless --config or --profile names a replacement.
 * fresh: true means the caller should copy `path` over the run copy.
 */
export function startRoster(args, pkgRoot) {
  const run = runRosterPath();
  if (args.config || args.profile || !existsSync(run)) {
    return { path: resolveConfig(args, pkgRoot), fresh: true };
  }
  return { path: run, fresh: false };
}

export function printHelp() {
  console.log(`cofiswarm-desktop — run the Cofiswarm Desktop UI + proxy + coordinator stack

Usage:
  cofiswarm-desktop [options]      Start the stack in the foreground; Ctrl-C stops it
  cofiswarm-desktop models [opts]  Download the models the roster needs (see below)

Options:
  --port <n>              Proxy port (env MATRIX_PROXY_PORT)
  --coordinator-port <n>  Coordinator port (env MATRIX_COORDINATOR_PORT)
  --ui-port <n>           UI HTTP port (env MATRIX_UI_PORT)
  --orchestrate-port <n>  Python orchestrate sidecar port (env ORCH_SIDECAR_PORT)
  --rag-port <n>          Python rag-ingest sidecar port (env RAG_INGEST_PORT)
  --rag-embedder <name>   RAG embedder: mlx (macOS) | llama (Linux); hash is for tests only
                          (env RAG_INGEST_EMBEDDER). llama runs an embedding server on
                          RAG_EMBED_PORT; fetch its model: models --model bge-base-en-v1.5
  --profile <name>        Bundled config: dist/config/<name>.json (default)
  --config <path>         Path to a custom swarm-config.json
  -h, --help              Show this help

Config resolution order:
  --config  >  --profile  >  ./matrix.config.json
            >  ~/.matrix/config.json  >  bundled default

Models (into MATRIX_MODEL_DIR, default /opt/cofiswarm-desktop/models):
  cofiswarm-desktop models            Fetch the roster's missing models
  cofiswarm-desktop models --list     Show the model catalogue
  cofiswarm-desktop models --defaults Fetch the catalogue's default set
  --model <id> / --tag <t>  Pick catalogue entries instead of the roster's files
  --skip <id> / --all       Narrow or widen --defaults, --model or --tag
  --config <path> / --profile <name>  Check that roster instead of the saved one
  --anyway                Download even if the roster won't fit this Mac's GPU limit
  Downloads come from huggingface.co (env MODELS_HF_BASE overrides).
`);
}
