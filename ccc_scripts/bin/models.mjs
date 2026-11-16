// Which llama.cpp model files the roster needs, which are missing from the
// model directory, and which catalogue entry can fetch each one. Shared by the
// launcher's startup line and `cofiswarm-desktop models`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_DIR_DEFAULTS } from './stack-ports.mjs';

const TAG = '[cofiswarm-desktop] models:';

function stripSlash(s) {
  let out = String(s);
  while (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

/** MATRIX_MODEL_DIR, else the stack default (same rule as the C++ path_expand). */
export function modelDir(env = process.env) {
  const raw = env.MATRIX_MODEL_DIR;
  return stripSlash(raw && raw.length ? raw : MODEL_DIR_DEFAULTS.default);
}

/** Mirror of coordinator_config::expand_model_path for a given model dir. */
export function expandModelPath(path, dir) {
  let out = String(path).split('${MATRIX_MODEL_DIR}').join(dir).split('$MATRIX_MODEL_DIR').join(dir);
  const roots = [MODEL_DIR_DEFAULTS.default, ...(MODEL_DIR_DEFAULTS.legacy || [])];
  for (const root of roots) {
    const prefix = `${stripSlash(root)}/`;
    if (dir !== stripSlash(root) && out.startsWith(prefix)) {
      out = `${dir}/${out.slice(prefix.length)}`;
      break;
    }
  }
  return out;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`${path}: ${err.message}`);
  }
}

/** Llama entries of model-catalog.json, each {id, dir, file, size_gb}. */
export function loadCatalog(path) {
  const doc = readJson(path);
  if (!doc || !Array.isArray(doc.models)) throw new Error(`${path}: "models" must be an array`);
  const out = [];
  doc.models.forEach((e, i) => {
    if (!e || typeof e !== 'object') throw new Error(`${path}: entry ${i}: not an object`);
    if ((e.backend ?? 'llama') !== 'llama') return;
    for (const field of ['id', 'dir', 'file']) {
      if (typeof e[field] !== 'string' || !e[field]) {
        throw new Error(`${path}: entry ${i}: "${field}" must be a non-empty string`);
      }
    }
    if (e.size_gb !== undefined && typeof e.size_gb !== 'number') {
      throw new Error(`${path}: entry ${i}: "size_gb" must be a number`);
    }
    out.push({ id: e.id, dir: e.dir, file: e.file, size_gb: e.size_gb ?? null });
  });
  return out;
}

// Same order as configure (proxy_configure_ports_build.cpp): backend, then engine,
// an empty string counting as absent. UI Launch writes backend and keeps a stale
// engine, so the other order reads a saved MLX agent as llama.
function agentEngine(agent) {
  for (const v of [agent.backend, agent.engine]) if (typeof v === 'string' && v) return v;
  return 'llama';
}

/** Distinct model dirs of the roster's MLX agents: [{path, agents}]. */
export function rosterMlxDirs(rosterPath, dir) {
  const doc = readJson(rosterPath);
  if (!doc || !Array.isArray(doc.agents)) throw new Error(`${rosterPath}: "agents" must be an array`);
  const rows = new Map();
  doc.agents.forEach((agent, i) => {
    if (!agent || typeof agent !== 'object' || agentEngine(agent) !== 'mlx') return;
    if (typeof agent.model !== 'string' || !agent.model) return;
    const path = expandModelPath(agent.model, dir);
    if (!rows.has(path)) rows.set(path, { path, agents: [] });
    rows.get(path).agents.push(typeof agent.name === 'string' && agent.name ? agent.name : `agent ${i}`);
  });
  return [...rows.values()];
}

/** models_scan_impl::mlx_dir_size: the top-level *.safetensors of a model dir; 0 if absent. */
export function mlxDirBytes(path) {
  let names;
  try {
    names = readdirSync(path);
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') console.error(`${TAG} cannot read ${path}:`, err);
    return 0;
  }
  let total = 0;
  for (const n of names.filter((x) => x.endsWith('.safetensors'))) {
    try {
      const st = statSync(join(path, n));
      if (st.isFile()) total += st.size;
    } catch (err) {
      console.error(`${TAG} cannot stat ${join(path, n)}:`, err);
    }
  }
  return total;
}

// proxy_memory_budget_apply: draft_model, else the draft named in extra_args.
const DRAFT_FLAGS = ['--spec-draft-model', '--model-draft'];

function draftOf(agent) {
  if (typeof agent.draft_model === 'string' && agent.draft_model) return agent.draft_model;
  const args = Array.isArray(agent.extra_args) ? agent.extra_args.map(String) : [];
  const i = args.findIndex((a) => DRAFT_FLAGS.includes(a));
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

/**
 * One row per distinct GGUF the roster's llama agents load (model and draft):
 * {path, rel, main, agents, agentsDetail}. rel is relative to dir, or null when
 * the file lives outside it; main is false for a file only loaded as a draft,
 * which shares its server's allowance.
 */
export function rosterModels(rosterPath, dir) {
  const doc = readJson(rosterPath);
  if (!doc || !Array.isArray(doc.agents)) throw new Error(`${rosterPath}: "agents" must be an array`);
  const rows = new Map();
  doc.agents.forEach((agent, i) => {
    if (!agent || typeof agent !== 'object') throw new Error(`${rosterPath}: agent ${i}: not an object`);
    if (agentEngine(agent) !== 'llama') return;
    const name = typeof agent.name === 'string' && agent.name ? agent.name : `agent ${i}`;
    const files = [[agent.model, true], [draftOf(agent), false]]
      .filter(([m]) => typeof m === 'string' && m.endsWith('.gguf'));
    for (const [file, main] of files) {
      const path = expandModelPath(file, dir);
      if (!rows.has(path)) {
        const rel = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null;
        rows.set(path, { path, rel, main: false, agents: [], agentsDetail: [] });
      }
      const row = rows.get(path);
      if (main) row.main = true;
      if (!row.agents.includes(name)) {
        row.agents.push(name);
        row.agentsDetail.push({
          name,
          gpu_layers: typeof agent.gpu_layers === 'number' ? agent.gpu_layers : null,
          extra_args: Array.isArray(agent.extra_args) ? agent.extra_args.map(String) : [],
        });
      }
    }
  });
  return [...rows.values()];
}

const MIN_GGUF_BYTES = 1024 * 1024;  // models_scan_impl::MIN_GGUF_BYTES: smaller is a stub

function scanInto(dir, out, depth) {
  let names;
  try {
    names = readdirSync(dir).sort();
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`${TAG} cannot scan ${dir}:`, err);
    return;
  }
  for (const name of names) {
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch (err) {
      console.error(`${TAG} cannot stat ${p}:`, err);
      continue;
    }
    if (name.endsWith('.gguf')) {
      if (st.isFile() && st.size >= MIN_GGUF_BYTES) out.push({ name: name.slice(0, -5), path: p, size: st.size });
    } else if (st.isDirectory() && name !== 'embed' && !existsSync(join(p, 'config.json')) && depth > 0) {
      scanInto(p, out, depth - 1);
    }
  }
}

/** The GGUFs configure can bind to: proxy_scan_models_dir (depth 2, no embed/, no HF dirs, no stubs). */
export function scanGgufs(dir) {
  const out = [];
  scanInto(dir, out, 2);
  return out;
}

const QUANT_TAILS = ['-q2_k_s', '-q2_k_m', '-q3_k_s', '-q3_k_m', '-q3_k_l', '-q4_k_s', '-q4_k_m',
  '-q5_k_s', '-q5_k_m', '-q6_k', '-q8_0', '-f16', '-f32', '-bf16', '-4bit', '-8bit'];

function family(name) {
  const lower = name.toLowerCase();
  const tail = QUANT_TAILS.find((t) => lower.length > t.length && lower.endsWith(t));
  return tail ? lower.slice(0, -tail.length) : lower;
}

/** proxy_catalog_resolve: exact stem, then case-insensitive, then the sole same-family file. */
export function bindOnDisk(path, scan) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const key = base.toLowerCase().endsWith('.gguf') ? base.slice(0, -5) : base;
  if (!key) return null;
  const exact = scan.find((e) => e.name === key);
  if (exact) return exact.path;
  const ci = scan.find((e) => e.name.toLowerCase() === key.toLowerCase());
  if (ci) return ci.path;
  const fam = family(key);
  const hits = [...new Set(scan.filter((e) => family(e.name) === fam).map((e) => e.path))];
  return hits.length === 1 ? hits[0] : null;
}

/**
 * A model file that is there and not empty. models_hf.sh skips only those
 * (`[ -s ]`), so an empty file left by an interrupted download is missing.
 */
export function nonEmpty(path) {
  try {
    return statSync(path).size > 0;
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') console.error(`${TAG} cannot stat ${path}:`, err);
    return false;
  }
}

/**
 * Rows whose file is not on disk (or is empty: {empty: true}), each with the
 * catalogue id that fetches it (or null), and the rows configure will bind to
 * another file on disk instead ({...row, hit}): those are not missing, Launch
 * runs them. An empty file is never bound: configure loads the path as named.
 */
export function planMissing(rows, catalog, exists = nonEmpty, scan = []) {
  const byRel = new Map(catalog.map((e) => [`${e.dir}/${e.file}`, e.id]));
  const missing = [];
  const bound = [];
  for (const r of rows) {
    if (exists(r.path)) continue;
    const id = r.rel ? byRel.get(r.rel) ?? null : null;
    if (existsSync(r.path)) {
      missing.push({ ...r, id, empty: true });
      continue;
    }
    const hit = bindOnDisk(r.path, scan);
    if (hit) bound.push({ ...r, hit });
    else missing.push({ ...r, id });
  }
  return { missing, bound };
}

/** One startup line, or null when every roster model file is present. Never throws. */
export function startupModelLine(rosterPath, catalogPath, env = process.env) {
  try {
    const dir = modelDir(env);
    const rows = rosterModels(rosterPath, dir);
    const { missing } = planMissing(rows, loadCatalog(catalogPath), nonEmpty, scanGgufs(dir));
    if (!missing.length) return null;
    const agents = new Set(missing.flatMap((m) => m.agents));
    const unknown = missing.filter((m) => m.id === null).length;
    return `${TAG} ${missing.length} of ${rows.length} roster model files missing `
      + `(${agents.size} ${agents.size === 1 ? 'agent' : 'agents'} affected) — fetch them with: cofiswarm-desktop models`
      + (unknown ? ` (${unknown} not in the catalogue: place ${unknown === 1 ? 'it' : 'them'} in ${dir} yourself)` : '');
  } catch (err) {
    console.error(`${TAG} roster model check failed:`, err);
    return `${TAG} cannot check roster models: ${err.message}`;
  }
}
