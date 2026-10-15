/** Desktop ports for the UI bundle. CRA only inlines REACT_APP_*.
 *  Numbers come from ccc_config/stack-defaults.json.
 *  npm start/build forwards MATRIX_PROXY_PORT into REACT_APP_PROXY_PORT.
 */
import defaults from '../../../ccc_config/stack-defaults.json';

function readPort(raw, fallback, label) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n >= 65536) {
    console.error(`${label}=${raw} is not a port; using ${fallback}`);
    return fallback;
  }
  return n;
}

const proxyDefault = defaults.ports.find((entry) => entry.name === 'MATRIX_PROXY_PORT').default;

export const PROXY_PORT = readPort(
  process.env.REACT_APP_PROXY_PORT, proxyDefault, 'REACT_APP_PROXY_PORT');

// First port the configure allocator assigns. Layout preview uses the same start.
export const DYNAMIC_PORT_BASE = defaults.dynamicPortBase;

export function devProxyUrl(path) {
  return `http://127.0.0.1:${PROXY_PORT}${path}`;
}
