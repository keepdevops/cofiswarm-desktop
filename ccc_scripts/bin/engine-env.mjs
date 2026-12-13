// Point the C++ services at the engines this package brings, unless the user has
// chosen others. Without this an MLX agent is spawned with a conda or system
// python that a fresh Mac does not have mlx_lm in.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// The proxy starts MLX through this wrapper (it adds /kv, the cache gauge) and
// looks for it under its project root, which here is the run directory.
function placeMlxWrapper(pythonDir, runDir) {
  const name = 'mlx_lm_metrics_server.py';
  const source = join(pythonDir, 'backends', name);
  if (!existsSync(source)) return;
  const dir = join(runDir, 'COMPUTE', 'backends');
  try {
    mkdirSync(dir, { recursive: true });
    copyFileSync(source, join(dir, name)); // every start, so upgrades take effect
  } catch (err) {
    console.error(`[cofiswarm-desktop] cannot install ${name}; MLX runs without its cache gauge:`, err);
  }
}

export function engineEnv(env, { binDir, venvPy, pythonDir, runDir, platform = process.platform }) {
  const out = {};
  if (platform === 'darwin') placeMlxWrapper(pythonDir, runDir);
  const llama = join(binDir, 'llama-server'); // shipped in macOS builds only
  if (!env.MATRIX_LLAMA_SERVER && existsSync(llama)) out.MATRIX_LLAMA_SERVER = llama;
  if (platform === 'darwin' && !env.MATRIX_MLX_PYTHON && existsSync(venvPy)) out.MATRIX_MLX_PYTHON = venvPy;
  return out;
}
