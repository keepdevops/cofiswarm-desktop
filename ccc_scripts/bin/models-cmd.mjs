// `cofiswarm-desktop models`: fetch the llama.cpp models the roster needs into
// MATRIX_MODEL_DIR. Selection and downloads are done by the shipped
// models_hf.sh / model_catalog.py; this picks the ids and sets the environment.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { startRoster } from './cli-args.mjs';
import {
  loadCatalog, mlxDirBytes, modelDir, nonEmpty, planMissing, rosterMlxDirs, rosterModels, scanGgufs,
} from './models.mjs';
import { fetchRosterMlx } from './models-mlx.mjs';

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

/** Null when dir (or the nearest existing parent mkdir -p would start from) is writable. */
function unwritable(dir) {
  let probe = dir;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  try {
    accessSync(probe, constants.W_OK);
    return null;
  } catch (err) {
    return `${TAG} cannot write the model directory ${dir} (${err.code} on ${probe}). `
      + 'Point it somewhere you own, e.g. export MATRIX_MODEL_DIR="$HOME/models", '
      + `or create it once: sudo mkdir -p ${dir} && sudo chown "$USER" ${dir}`;
  }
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
  const refuse = (msg) => {
    console.error(`${TAG} ${msg}`);
    return 1;
  };
  const picks = opts.pass.some((a) => a === '--model' || a === '--tag');
  // models_hf.sh would honour one of these and drop the other without a word.
  if (opts.list && (opts.pass.length || opts.defaults || opts.anyway || opts.config || opts.profile)) {
    return refuse('--list takes no other options');
  }
  if (opts.defaults && picks) {
    return refuse('--defaults cannot be combined with --model or --tag: use --defaults [--skip ID] '
      + 'for the default set, or --model / --tag for a chosen one');
  }
  if ((opts.config || opts.profile) && (opts.defaults || opts.pass.length)) {
    return refuse('--config and --profile choose the roster, which --defaults, --model and --tag do not use');
  }
  // --skip/--all narrow or widen a catalogue selection; alone, models_hf.sh would
  // read them as "the default set" (tens of GB) while no options means the roster.
  const selects = opts.defaults || opts.pass.some((a) => a === '--model' || a === '--tag');
  if (!selects && opts.pass.some((a) => a === '--skip' || a === '--all')) {
    console.error(`${TAG} --skip and --all pick from the catalogue: use them with --defaults, --model or --tag `
      + '(models with no options fetches the roster\'s missing files)');
    return 1;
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
  const canWrite = () => {
    const why = unwritable(dir);
    if (why) console.error(why);
    return !why;
  };
  const needScript = () => {
    if (script.path) return true;
    console.error(`${TAG} downloader not found at ${script.candidates.join(' or ')} — reinstall Cofiswarm Desktop`);
    return false;
  };

  const ready = () => Boolean(ctx.download) || needScript();
  if (opts.list) return ready() ? download(['--list']) : 1;
  if (opts.pass.length) return canWrite() && ready() ? download(opts.pass) : 1;

  let catalog;
  let rosterPath;
  const mlx = () => fetchRosterMlx({ rosterPath, modelRoot: dir, catalogPath, pkgRoot: ctx.pkgRoot, env });
  let rows;
  let reservedBytes = 0;
  try {
    catalog = loadCatalog(catalogPath);
    if (opts.defaults) {
      rows = null;
    } else {
      const roster = startRoster(opts, ctx.pkgRoot);
      rosterPath = roster.path;
      rows = rosterModels(roster.path, dir);
      reservedBytes = rosterMlxDirs(roster.path, dir).reduce((n, m) => n + mlxDirBytes(m.path), 0);
      console.log(`${TAG} roster ${roster.path}`);
    }
  } catch (err) {
    console.error(`${TAG} cannot read the roster or catalogue:`, err);
    return 1;
  }

  if (rows) {
    const { missing, bound } = planMissing(rows, catalog, nonEmpty, scanGgufs(dir));
    for (const b of bound) {
      console.log(`${TAG} ${b.path} is not on disk; Launch uses ${b.hit} instead (same model family)`);
    }
    if (!missing.length) {
      console.log(`${TAG} all ${rows.length} roster model files present in ${dir}`);
      return mlx();
    }
    for (const m of missing.filter((x) => x.empty)) {
      const next = m.id === null ? 'replace it yourself' : 'fetching it again';
      console.warn(`${TAG} ${m.path} is empty (an interrupted download?); ${next}`);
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
    if (ctx.fit && !(await ctx.fit({ rows: loaded, catalog, opts, reservedBytes })).proceed) return 1;
    if (!canWrite() || !ready()) return 1;
    const code = await download(ids.flatMap((id) => ['--model', id]));
    return code || mlx();
  }

  // --defaults fetches a library, not a set that runs together: no fit check.
  return canWrite() && ready() ? download([]) : 1;
}
