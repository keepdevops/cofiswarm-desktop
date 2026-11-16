// `cofiswarm-desktop models`: fetch the llama.cpp models the roster needs into
// MATRIX_MODEL_DIR. Selection and downloads are done by the shipped
// models_hf.sh / model_catalog.py; this picks the ids and sets the environment.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startRoster } from './cli-args.mjs';
import {
  loadCatalog, modelDir, planMissing, rosterModels, scanGgufs,
} from './models.mjs';

const TAG = '[cofiswarm-desktop] models:';
const HF_DEFAULT = 'https://huggingface.co';
const PASS_VALUE = new Set(['--model', '--skip', '--tag']);
const PASS_FLAG = new Set(['--all']);

/** Parse `models` arguments. Returns {opts} or {error}. */
export function parseModelsArgs(argv) {
  const opts = { pass: [], list: false, defaults: false, anyway: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--list') opts.list = true;
    else if (a === '--defaults') opts.defaults = true;
    else if (a === '--anyway') opts.anyway = true;
    else if (PASS_FLAG.has(a)) opts.pass.push(a);
    else if (PASS_VALUE.has(a) || a === '--config' || a === '--profile') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return { error: `${a} needs a value` };
      if (PASS_VALUE.has(a)) opts.pass.push(a, v);
      else opts[a.slice(2)] = v;
      i++;
    } else return { error: `unknown models option: ${a} (see --help)` };
  }
  return { opts };
}

function findScript(pkgRoot) {
  const candidates = [
    join(pkgRoot, 'ccc_scripts', 'models_hf.sh'),  // npm package and repo
    join(pkgRoot, 'dist', 'scripts', 'models_hf.sh'),  // dist tarball
  ];
  return { path: candidates.find((p) => existsSync(p)) ?? null, candidates };
}

function runDownloader(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn('bash', [script, ...args], { env, stdio: 'inherit' });
    child.on('error', (err) => {
      console.error(`${TAG} cannot run ${script}:`, err);
      resolve(1);
    });
    child.on('close', (code, signal) => {
      if (signal) console.error(`${TAG} downloader stopped by ${signal}`);
      resolve(code ?? 1);
    });
  });
}

/**
 * Exit code for `cofiswarm-desktop models <argv>`.
 * ctx: {pkgRoot, env,
 *       fit?: async ({rows, catalog, opts}) -> {proceed: boolean},  // pre-download check
 *       download?: async (args) -> exit code}                        // test seam
 */
export async function runModels(argv, ctx) {
  const parsed = parseModelsArgs(argv);
  if (parsed.error) {
    console.error(`${TAG} ${parsed.error}`);
    return 1;
  }
  const { opts } = parsed;
  if (opts.help) {
    const { printHelp } = await import('./cli-args.mjs');
    printHelp();
    return 0;
  }
  const dir = modelDir(ctx.env);
  const catalogPath = ctx.env.MATRIX_MODEL_CATALOG
    || join(ctx.pkgRoot, 'dist', 'python', 'config', 'model-catalog.json');
  const env = {
    ...ctx.env,
    MATRIX_MODEL_DIR: dir,
    MATRIX_MODEL_CATALOG: catalogPath,
    MODELS_HF_BASE: ctx.env.MODELS_HF_BASE || HF_DEFAULT,
  };
  const script = findScript(ctx.pkgRoot);
  const download = ctx.download ?? ((args) => runDownloader(script.path, args, env));
  const needScript = () => {
    if (script.path) return true;
    console.error(`${TAG} downloader not found at ${script.candidates.join(' or ')} — reinstall Cofiswarm Desktop`);
    return false;
  };

  if (opts.list) return needScript() ? download(['--list']) : 1;
  if (opts.pass.length) return needScript() ? download(opts.pass) : 1;

  let catalog;
  let rows;
  try {
    catalog = loadCatalog(catalogPath);
    if (opts.defaults) {
      rows = null;
    } else {
      const roster = startRoster(opts, ctx.pkgRoot);
      rows = rosterModels(roster.path, dir);
      console.log(`${TAG} roster ${roster.path}`);
    }
  } catch (err) {
    console.error(`${TAG} cannot read the roster or catalogue:`, err);
    return 1;
  }

  if (rows) {
    const { missing, bound } = planMissing(rows, catalog, existsSync, scanGgufs(dir));
    for (const b of bound) {
      console.log(`${TAG} ${b.path} is not on disk; Launch uses ${b.hit} instead (same model family)`);
    }
    if (!missing.length) {
      console.log(`${TAG} all ${rows.length} roster model files present in ${dir}`);
      return 0;
    }
    for (const m of missing.filter((x) => x.id === null)) {
      console.error(`${TAG} not in the catalogue, place it yourself: ${m.path} (agents: ${m.agents.join(', ')})`);
    }
    const ids = [...new Set(missing.filter((x) => x.id !== null).map((x) => x.id))];
    if (!ids.length) return 1;
    // Only when something will be downloaded: is the whole roster going to fit?
    // Size what Launch will load: a bound row is its substitute file.
    const hits = new Map(bound.map((b) => [b.path, b.hit]));
    const loaded = rows.map((r) => (hits.has(r.path) ? { ...r, path: hits.get(r.path), rel: null } : r));
    if (ctx.fit && !(await ctx.fit({ rows: loaded, catalog, opts })).proceed) return 1;
    if (!ctx.download && !needScript()) return 1;
    return download(ids.flatMap((id) => ['--model', id]));
  }

  // --defaults fetches a library, not a set that runs together: no fit check.
  return needScript() ? download([]) : 1;
}
