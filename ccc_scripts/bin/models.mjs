// Which llama.cpp model files the roster needs, which are missing from the
// model directory, and which catalogue entry can fetch each one. Shared by the
// launcher's startup line and `cofiswarm-desktop models`.
import { existsSync, readFileSync } from 'node:fs';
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

function agentEngine(agent) {
  return String(agent.engine ?? agent.backend ?? 'llama');
}

/**
 * One row per distinct GGUF the roster's llama agents load (model and
 * draft_model): {path, rel, agents, agentsDetail}. rel is relative to dir,
 * or null when the file lives outside it.
 */
export function rosterModels(rosterPath, dir) {
  const doc = readJson(rosterPath);
  if (!doc || !Array.isArray(doc.agents)) throw new Error(`${rosterPath}: "agents" must be an array`);
  const rows = new Map();
  doc.agents.forEach((agent, i) => {
    if (!agent || typeof agent !== 'object') throw new Error(`${rosterPath}: agent ${i}: not an object`);
    if (agentEngine(agent) !== 'llama') return;
    const name = typeof agent.name === 'string' && agent.name ? agent.name : `agent ${i}`;
    const files = [agent.model, agent.draft_model].filter((m) => typeof m === 'string' && m.endsWith('.gguf'));
    for (const file of files) {
      const path = expandModelPath(file, dir);
      if (!rows.has(path)) {
        const rel = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null;
        rows.set(path, { path, rel, agents: [], agentsDetail: [] });
      }
      const row = rows.get(path);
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

/** Rows whose file is not on disk, each with the catalogue id that fetches it (or null). */
export function planMissing(rows, catalog, exists = existsSync) {
  const byRel = new Map(catalog.map((e) => [`${e.dir}/${e.file}`, e.id]));
  const missing = rows
    .filter((r) => !exists(r.path))
    .map((r) => ({ ...r, id: r.rel ? byRel.get(r.rel) ?? null : null }));
  return { missing };
}

/** One startup line, or null when every roster model file is present. Never throws. */
export function startupModelLine(rosterPath, catalogPath, env = process.env) {
  try {
    const dir = modelDir(env);
    const rows = rosterModels(rosterPath, dir);
    const { missing } = planMissing(rows, loadCatalog(catalogPath));
    if (!missing.length) return null;
    const agents = new Set(missing.flatMap((m) => m.agents));
    const unknown = missing.filter((m) => m.id === null).length;
    return `${TAG} ${missing.length} of ${rows.length} roster model files missing `
      + `(${agents.size} agents affected) — fetch them with: cofiswarm-desktop models`
      + (unknown ? ` (${unknown} not in the catalogue: place them in ${dir} yourself)` : '');
  } catch (err) {
    console.error(`${TAG} roster model check failed:`, err);
    return `${TAG} cannot check roster models: ${err.message}`;
  }
}
