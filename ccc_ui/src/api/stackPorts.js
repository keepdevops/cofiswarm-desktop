/** Desktop ports for the UI bundle. CRA only inlines REACT_APP_*.
 *  Numbers match ccc_scripts/bin/stack-ports.mjs and stack_ports.h.
 *  npm start/build forwards MATRIX_PROXY_PORT into REACT_APP_PROXY_PORT.
 */

function readPort(raw, fallback, label) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n >= 65536) {
    console.error(`${label}=${raw} is not a port; using ${fallback}`);
    return fallback;
  }
  return n;
}

export const PROXY_PORT = readPort(process.env.REACT_APP_PROXY_PORT, 3002, 'REACT_APP_PROXY_PORT');

// First port the configure allocator assigns. Layout preview uses the same start.
export const DYNAMIC_PORT_BASE = 8080;

export function devProxyUrl(path) {
  return `http://127.0.0.1:${PROXY_PORT}${path}`;
}
