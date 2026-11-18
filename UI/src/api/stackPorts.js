/** Desktop ports for the UI bundle. Vite only inlines VITE_*.
 *  Defaults come from stackDefaults.gen.js, generated from
 *  DATA/config/stack-defaults.json by ccc_scripts/gen_stack_defaults.py, so the
 *  bundle never imports another layer's files.
 *  npm start/build forwards MATRIX_PROXY_PORT into VITE_PROXY_PORT.
 */
import { PORT_DEFAULTS } from './stackDefaults.gen';

function readPort(raw, fallback, label) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n >= 65536) {
    console.error(`${label}=${raw} is not a port; using ${fallback}`);
    return fallback;
  }
  return n;
}

const proxyDefault = PORT_DEFAULTS.MATRIX_PROXY_PORT;
if (!Number.isInteger(proxyDefault)) {
  throw new Error('stackDefaults.gen.js has no MATRIX_PROXY_PORT — run python3 ccc_scripts/gen_stack_defaults.py');
}

export const PROXY_PORT = readPort(
  import.meta.env.VITE_PROXY_PORT, proxyDefault, 'VITE_PROXY_PORT');

export function devProxyUrl(path) {
  return `http://127.0.0.1:${PROXY_PORT}${path}`;
}
