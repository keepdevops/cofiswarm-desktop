import { BACKENDS, normalizeBackend } from './coordinatorData';

// Display helpers only. Whether a backend can load a model is the proxy's call
// (POST /api/configure/plan answers it as `problems`); nothing here judges.

const labelOf = (id) => BACKENDS.find((b) => b.id === id)?.label || id;

// Where to get models for a backend when none are installed.
const FETCH_HINT = {
  mlx: 'bash ccc_scripts/mlx-models.sh',
  vllm: 'bash ccc_scripts/vllm-models.sh',
  llama: 'bash ccc_scripts/models_hf.sh',
};

/** Scanned models ({ name, path, backend }) that `backend` can load. */
export function modelsForBackend(backend, models) {
  const id = normalizeBackend(backend);
  return (Array.isArray(models) ? models : []).filter(
    (m) => m && typeof m === 'object' && normalizeBackend(m.backend) === id && (m.path || m.name),
  );
}

function stem(p) {
  return String(p || '').split('/').pop().replace(/\.gguf$/i, '').toLowerCase();
}

/** Catalogue path that `backend` can load, closest to `current`. */
export function modelForBackend(current, backend, models) {
  const fits = modelsForBackend(backend, models);
  if (fits.length === 0) return null;
  const cur = stem(current);
  const pick = (m) => m.path || m.name;
  const exact = fits.find((m) => m.path === current || stem(m.path) === cur || stem(m.name) === cur);
  if (exact) return pick(exact);
  let best = fits[0];
  let bestN = 0;
  fits.forEach((m) => {
    const t = stem(m.path || m.name);
    let n = 0;
    while (n < t.length && n < cur.length && t[n] === cur[n]) n += 1;
    if (n > bestN) { bestN = n; best = m; }
  });
  return pick(bestN >= 6 ? best : fits[0]);
}

/** What to do about a mismatch: the models that fit, or how to fetch one. */
export function backendFixHint(backend, models) {
  const id = normalizeBackend(backend);
  const fits = modelsForBackend(id, models);
  if (fits.length > 0) {
    const names = fits.slice(0, 3).map((m) => m.name || m.path).join(', ');
    return `Pick one of the ${labelOf(id)} models (${names}${fits.length > 3 ? ', …' : ''}) or another backend.`;
  }
  const fetch = FETCH_HINT[id];
  return `No ${labelOf(id)} models are installed${fetch ? `: download one with ${fetch}` : ''}, `
    + 'or pick another backend.';
}

/** The proxy's problems with each agent's backend attached, for the fix hint. */
export function withBackend(problems, agents) {
  const byName = new Map((Array.isArray(agents) ? agents : []).map((a) => [a?.name, a?.backend]));
  return (problems || []).map((p) => ({ ...p, backend: normalizeBackend(byName.get(p.agent)) }));
}

/** Problems grouped by message: [{ backend, message, names }], for display. */
export function groupProblems(problems) {
  const by = new Map();
  (problems || []).forEach((p) => {
    if (!by.has(p.message)) by.set(p.message, { backend: p.backend, message: p.message, names: [] });
    by.get(p.message).names.push(p.agent);
  });
  return [...by.values()];
}
