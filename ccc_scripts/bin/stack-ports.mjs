// Desktop stack ports. Same numbers as cpp_core/src/stack_ports.h.
// Copied next to the launcher by stage-dist.sh; import it as ./stack-ports.mjs.
import { homedir } from 'os';
import { join } from 'path';

export const STACK_PORTS = [
  ['MATRIX_UI_PORT', 3000, 'UI server'],
  ['MATRIX_PROXY_PORT', 3002, 'proxy'],
  ['ORCH_SIDECAR_PORT', 3003, 'orchestrate sidecar'],
  ['MATRIX_COORDINATOR_PORT', 8000, 'coordinator'],
  ['RAG_INGEST_PORT', 8001, 'RAG ingest'],
  ['FILES_SIDECAR_PORT', 8002, 'files sidecar'],
];

export const DEFAULT_SLOTS_DIR = join(homedir(), '.matrix', 'slots');
export const DEFAULT_ACTIVE_CONFIG = '/tmp/matrix-active-config.json';

function entry(name) {
  const found = STACK_PORTS.find(([key]) => key === name);
  if (!found) {
    console.error(`[stack-ports] unknown port ${name}`);
    process.exit(1);
  }
  return found;
}

export function stackPort(name, explicit) {
  const [, fallback] = entry(name);
  const raw = explicit !== undefined && explicit !== null && explicit !== ''
    ? String(explicit)
    : process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n >= 65536) {
    console.error(`[stack-ports] ${name}=${raw} is not a port; using ${fallback}`);
    return fallback;
  }
  return n;
}

export function slotsDir() {
  return process.env.MATRIX_SLOTS_DIR || DEFAULT_SLOTS_DIR;
}

export function activeConfigPath() {
  return process.env.MATRIX_ACTIVE_CONFIG || DEFAULT_ACTIVE_CONFIG;
}
