import { FILES_BASE } from './base';

/**
 * Client for the per-session file workspace sidecar (:8002). Every call is a
 * POST carrying the active sessionId — the server confines all paths to that
 * session's sandbox, so paths here are always workspace-relative (e.g.
 * "src/main.py"), never absolute. All helpers throw loudly on a non-2xx so the
 * UI can surface an error state rather than fail silently (CLAUDE.md §2/§3).
 */
async function postJson(path, body) {
  const res = await fetch(`${FILES_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const reason = await res.text().catch(() => '');
    throw new Error(`${path} failed (${res.status})${reason ? `: ${reason}` : ''}`);
  }
  return res.json();
}

/** List a directory. path '' is the workspace root. → {path, entries:[{name,is_dir,size}]} */
export async function listDir({ sessionId, path = '' }) {
  return postJson('/api/session/files/list', { session_id: sessionId, path });
}

/** Read a file into the editor. → {path, content, language} */
export async function readFile({ sessionId, path }) {
  return postJson('/api/session/files/read', { session_id: sessionId, path });
}

/** Write editor contents back to disk. → {path, bytes} */
export async function writeFile({ sessionId, path, content }) {
  return postJson('/api/session/files/write', { session_id: sessionId, path, content });
}

/** Copy a file or directory tree within the workspace. → {src, dst, is_dir} */
export async function copyFile({ sessionId, src, dst }) {
  return postJson('/api/session/files/copy', { session_id: sessionId, src, dst });
}

export async function filesHealth() {
  try {
    const res = await fetch(`${FILES_BASE}/health`);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    console.error('[files] health failed:', err);
    return { ok: false, error: err?.message || 'unreachable' };
  }
}
