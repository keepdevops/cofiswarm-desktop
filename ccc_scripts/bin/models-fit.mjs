// Before `cofiswarm-desktop models` downloads, check the roster fits this
// machine's GPU budget, by memory size only, never by chip or card name. The
// budget comes from `proxy --print-gpu-budget`, the same rule configure
// enforces (gpu_budget.h), so the two cannot disagree.
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const TAG = '[cofiswarm-desktop] models:';
const GiB = 1024 ** 3;
const SERVER_OVERHEAD = 0.5 * GiB;  // the proxy's per-server allowance
const ALL_LAYERS = 99;              // gpu_detect::kAllLayers

const gb1 = (bytes) => (bytes / GiB).toFixed(1);

/** The proxy's GPU pool: {gpuBytes, totalBytes, source, sharesHostRam} or {error}. */
export function readGpuBudget(pkgRoot, env) {
  const bin = join(pkgRoot, 'dist', 'bin', 'proxy');
  if (!existsSync(bin)) return { error: `no proxy binary at ${bin}` };
  // Loopback, an unbindable port and a hard kill: a binary that does not know
  // the flag would otherwise start serving.
  const r = spawnSync(bin, ['--print-gpu-budget'], {
    env: { ...env, MATRIX_BIND_HOST: '127.0.0.1', MATRIX_PROXY_PORT: '1' },
    encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
  });
  if (r.error) return { error: `${bin} --print-gpu-budget: ${r.error.message}` };
  if (r.status !== 0) return { error: `${bin} --print-gpu-budget exited ${r.status ?? r.signal}` };
  let doc;
  try {
    doc = JSON.parse(String(r.stdout).trim().split('\n').pop());
  } catch (err) {
    return { error: `${bin} --print-gpu-budget printed no JSON (${err.message})` };
  }
  for (const [field, type] of [['gpu_bytes', 'number'], ['total_bytes', 'number'],
    ['source', 'string'], ['shares_host_ram', 'boolean']]) {
    if (typeof doc?.[field] !== type) return { error: `--print-gpu-budget: "${field}" must be a ${type}` };
  }
  return {
    gpuBytes: doc.gpu_bytes, totalBytes: doc.total_bytes,
    source: doc.source, sharesHostRam: doc.shares_host_ram,
  };
}

function pinnedToCpu(extraArgs) {
  for (let i = 0; i + 1 < extraArgs.length; i++) {
    if ((extraArgs[i] === '--device' || extraArgs[i] === '-dev') && extraArgs[i + 1] === 'none') return true;
  }
  return false;
}

/** Layers an agent puts on the GPU, after the Mac's pin lift (as the proxy does). */
function gpuLayers(a, unified, defaultLayers) {
  if (unified && pinnedToCpu(a.extra_args)) return ALL_LAYERS;
  if (!unified && pinnedToCpu(a.extra_args)) return 0;
  return a.gpu_layers ?? defaultLayers;
}

/**
 * gpu_detect::default_gpu_layers for a host whose GPU was found (a known
 * budget): MATRIX_DEFAULT_GPU_LAYERS when it parses like std::stoi, else all.
 */
export function defaultGpuLayers(env) {
  const raw = env.MATRIX_DEFAULT_GPU_LAYERS;
  if (!raw) return ALL_LAYERS;
  const m = /^\s*([+-]?\d+)/.exec(raw);
  if (m) return Number.parseInt(m[1], 10);
  console.warn(`${TAG} MATRIX_DEFAULT_GPU_LAYERS='${raw}' is not an integer; ignoring.`);
  return ALL_LAYERS;
}

/**
 * Estimated GPU memory for the roster rows: each distinct GPU-resident model
 * once (its file if present, else the catalogue's size_gb) plus the per-server
 * allowance. {needBytes, unknown, partial, fits}.
 */
export function fitEstimate(rows, catalog, budget, stat = statSync, reservedBytes = 0,
  defaultLayers = ALL_LAYERS) {
  const sizes = new Map(catalog.map((e) => [`${e.dir}/${e.file}`, e.size_gb]));
  let needBytes = 0;
  let partial = false;
  const unknown = [];
  for (const r of rows) {
    const layers = r.agentsDetail.map((a) => gpuLayers(a, budget.sharesHostRam, defaultLayers));
    if (!layers.some((n) => n > 0)) continue;
    if (layers.some((n) => n > 0 && n < ALL_LAYERS)) partial = true;
    let bytes = null;
    try {
      bytes = stat(r.path).size;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`${TAG} cannot stat ${r.path}:`, err);
      const gb = r.rel ? sizes.get(r.rel) : null;
      if (typeof gb === 'number') bytes = gb * 1e9;
    }
    if (bytes === null) unknown.push(r.rel ?? r.path);
    // A draft-only file is loaded by its main model's server: no allowance of its own.
    needBytes += (bytes ?? 0) + (r.main === false ? 0 : SERVER_OVERHEAD);
  }
  // MLX weights: configure reserves them in the shared Mac pool, before llama sizing.
  if (budget.sharesHostRam) needBytes += reservedBytes;
  return { needBytes, unknown, partial, fits: needBytes <= budget.gpuBytes };
}

/** The ctx.fit hook for runModels. readBudget is injectable for tests. */
export function makeFit(pkgRoot, env, readBudget = readGpuBudget) {
  return async ({ rows, catalog, opts, reservedBytes = 0 }) => {
    const off = env.MATRIX_MEMORY_BUDGET;
    if (off === 'off' || off === '0') {
      console.log(`${TAG} fit check off (MATRIX_MEMORY_BUDGET=${off}), as configure's budget is`);
      return { proceed: true };
    }
    const budget = readBudget(pkgRoot, env);
    if (budget.error || !(budget.gpuBytes > 0)) {
      const why = budget.error ?? `no GPU memory limit known (${budget.source})`;
      console.error(`${TAG} cannot check fit: ${why}`);
      return { proceed: true };
    }
    const e = fitEstimate(rows, catalog, budget, statSync, reservedBytes, defaultGpuLayers(env));
    const note = e.unknown.length ? ` (not counted, size unknown: ${e.unknown.join(', ')})` : '';
    if (e.fits) {
      console.log(`${TAG} fits — about ${gb1(e.needBytes)} of ${gb1(budget.gpuBytes)} GB GPU memory (${budget.source})${note}`);
      return { proceed: true };
    }
    const head = `${TAG} this roster needs about ${gb1(e.needBytes)} GB of GPU memory but this `
      + `machine's GPU limit is ${gb1(budget.gpuBytes)} GB (${budget.source}).`;
    // The estimate is weights plus allowances, no KV cache: over the limit means
    // the weights alone do not fit, and the proxy only cuts context to its floor.
    if (!budget.sharesHostRam) {
      console.warn(`${head} The weights alone exceed it: engines may fail to load or run partly `
        + `on the CPU. Choose smaller models, run fewer distinct models, or lower gpu_layers.${note}`);
      return { proceed: true };
    }
    if (e.partial) {
      console.warn(`${head} Partially offloaded models may still fit.${note}`);
      return { proceed: true };
    }
    if (opts.anyway) {
      console.warn(`${head} Downloading anyway (--anyway).${note}`);
      return { proceed: true };
    }
    console.error(`${head} Launch would be refused. Choose smaller models, run fewer distinct `
      + `models, or pass --anyway to download regardless.${note}`);
    return { proceed: false };
  };
}
