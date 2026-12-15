// `cofiswarm-desktop models`, the MLX half: a roster's MLX agents load a model
// directory, not a .gguf, so mlx-models.sh fetches the missing ones.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { rosterMlxDirs } from './models.mjs';

const TAG = '[cofiswarm-desktop] models:';

// {ids, unknown}: catalogue ids to fetch, and missing dirs the catalogue lacks.
export function planMlx(dirs, entries, modelRoot, present) {
  const ids = [];
  const unknown = [];
  for (const d of dirs.filter((x) => !present(x.path))) {
    const hit = entries.find((e) => e.backend === 'mlx' && typeof e.repo === 'string'
      && join(modelRoot, e.dir, basename(e.repo)) === d.path);
    if (hit) ids.push(hit.id); else unknown.push(d);
  }
  return { ids, unknown };
}

// Exit code: 0 when every MLX directory of the roster is on disk afterwards.
export function fetchRosterMlx({ rosterPath, modelRoot, catalogPath, pkgRoot, env, platform = process.platform }) {
  if (platform !== 'darwin') return 0; // MLX agents cannot run elsewhere
  let plan;
  try {
    const entries = JSON.parse(readFileSync(catalogPath, 'utf8')).models;
    if (!Array.isArray(entries)) throw new Error(`${catalogPath}: "models" must be an array`);
    plan = planMlx(rosterMlxDirs(rosterPath, modelRoot), entries, modelRoot,
      (p) => existsSync(join(p, 'config.json')));
  } catch (err) {
    console.error(`${TAG} cannot work out the MLX models:`, err);
    return 1;
  }
  for (const d of plan.unknown) {
    console.error(`${TAG} not in the catalogue, place it yourself: ${d.path} (agents: ${d.agents.join(', ')})`);
  }
  if (plan.ids.length) {
    const script = [join(pkgRoot, 'dist', 'scripts', 'mlx-models.sh'), join(pkgRoot, 'ccc_scripts', 'mlx-models.sh')]
      .find((p) => existsSync(p));
    const venvPy = join(pkgRoot, 'dist', 'python', '.venv', 'bin', 'python');
    if (!script || !(env.MATRIX_MLX_PYTHON || existsSync(venvPy))) {
      console.error(`${TAG} cannot download MLX models: ${script ? 'the Python venv is missing (run install.sh)'
        : 'mlx-models.sh is not in this package'}`);
      return 1;
    }
    const r = spawnSync('bash', [script, ...plan.ids.flatMap((id) => ['--model', id])], {
      stdio: 'inherit', env: { MATRIX_MLX_PYTHON: venvPy, ...env },
    });
    if (r.status !== 0) {
      console.error(`${TAG} the MLX download failed (${r.error?.message || `exit ${r.status}`})`);
      return 1;
    }
  }
  return plan.unknown.length ? 1 : 0;
}
