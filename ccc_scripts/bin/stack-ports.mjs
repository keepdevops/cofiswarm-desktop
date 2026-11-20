// Desktop stack ports. Numbers come from DATA/config/stack-defaults.json.
// Copied next to the launcher by stage-dist.sh; import it as ./stack-ports.mjs.
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
// Repo checkout, npm package, dist tarball — in that order. The npm package
// ships dist/config/ but not DATA/config/, so without the middle entry an
// installed cofiswarm-desktop exited at import time.
const candidates = [
  join(here, '..', '..', 'DATA/config', 'stack-defaults.json'),  // repo: ccc_scripts/bin/
  join(here, '..', '..', 'dist', 'config', 'stack-defaults.json'),  // npm: ccc_scripts/bin/
  join(here, 'config', 'stack-defaults.json'),  // tarball: dist/
];
const defaultsPath = candidates.find((path) => existsSync(path));
if (!defaultsPath) {
  console.error(`[stack-ports] stack-defaults.json not found at ${candidates.join(' or ')}`);
  process.exit(1);
}
const defaults = JSON.parse(readFileSync(defaultsPath, 'utf8'));

export const STACK_PORTS = defaults.ports.map((entry) => [entry.name, entry.default, entry.label]);
export const DEFAULT_ACTIVE_CONFIG = defaults.activeConfig;
// { default, legacy[] }: the model root and the older roots path_expand rewrites.
export const MODEL_DIR_DEFAULTS = defaults.modelDir;

function entry(name) {
  const found = defaults.ports.find((item) => item.name === name);
  if (!found) {
    console.error(`[stack-ports] unknown port ${name}`);
    process.exit(1);
  }
  return found;
}

function parsePort(raw, fallback, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n >= 65536) {
    console.error(`[stack-ports] ${label}=${raw} is not a port; using ${fallback}`);
    return fallback;
  }
  return n;
}

export function stackPort(name, explicit) {
  const found = entry(name);
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    return parsePort(explicit, found.default, name);
  }
  const keys = [name, ...(found.aliases || [])];
  for (const key of keys) {
    const raw = process.env[key];
    if (raw !== undefined && raw !== '') return parsePort(raw, found.default, key);
  }
  return found.default;
}

export function slotsDir() {
  if (process.env.MATRIX_SLOTS_DIR) return process.env.MATRIX_SLOTS_DIR;
  const home = homedir();
  if (home) return join(home, defaults.slotsDir.homeRelative);
  return defaults.slotsDir.fallback;
}

/** MATRIX_LLAMA_SERVER, else <MATRIX_PREFIX or the stack prefix> + llamaServer.suffix. */
export function llamaServerPath(env = process.env) {
  if (env.MATRIX_LLAMA_SERVER) return env.MATRIX_LLAMA_SERVER;
  return (env.MATRIX_PREFIX || defaults.prefix) + defaults.llamaServer.suffix;
}

export function activeConfigPath() {
  return process.env.MATRIX_ACTIVE_CONFIG || DEFAULT_ACTIVE_CONFIG;
}
