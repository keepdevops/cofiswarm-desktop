/**
 * The UI's one HTTP transport. Every request to the proxy, the coordinator or
 * the MLX routes goes through `send` (or `sendUrl` for a full URL), and this is
 * the only file that calls `fetch` (oxlint enforces it: .oxlintrc.json).
 *
 * `send` returns the Response unchanged, so each endpoint wrapper keeps its own
 * status handling and its own error log, and checks the body with a guard from
 * apiTypes.js. A network failure is never swallowed here: it rejects the
 * returned promise as fetch raised it.
 */
import { API_BASE } from './base';

/** @typedef {import('./apiTypes').RequestOptions} RequestOptions */

/** A failed API call: non-2xx status, unexpected body shape, or network error. */
export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, url?: string, cause?: unknown }} [detail]
   */
  constructor(message, { status = 0, url = '', cause } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.url = url;
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * True when this HTTP status says a write was refused. After anything else (no answer,
 * a timeout, a gateway error) it may have been stored.
 */
export const isRefusedStatus = (status) => status >= 400 && status <= 501;

/** Absolute URL for an API path ('/models') under `base` (default API_BASE). */
export function apiUrl(path, base = API_BASE) {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new ApiError(`API path must start with '/': ${String(path)}`);
  }
  return `${base}${path}`;
}

/**
 * Fetch a full URL. The init object is passed to fetch as given.
 * @param {string} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function sendUrl(url, init) {
  // Errors pass through unchanged (TypeError for a refused connection,
  // AbortError for a timeout): each wrapper logs its failure with the
  // endpoint's own context, so logging here as well would double every line.
  return init === undefined ? fetch(url) : fetch(url, init);
}

/**
 * Fetch an API path. `base` picks the route family (API_BASE or MLX_API_BASE);
 * everything else is passed to fetch unchanged.
 * @param {string} path
 * @param {RequestOptions} [options]
 * @returns {Promise<Response>}
 */
export function send(path, options) {
  if (options === undefined) return sendUrl(apiUrl(path));
  const { base, ...init } = options;
  return sendUrl(apiUrl(path, base), init);
}
