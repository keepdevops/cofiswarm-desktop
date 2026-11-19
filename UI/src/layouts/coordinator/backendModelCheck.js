import { BACKENDS, normalizeBackend } from './coordinatorData';

// Whether a backend can load a model, by the same rules the proxy's pre-flight
// applies at Launch, so the editor and the Launch button refuse what the proxy
// would reject instead of showing it afterwards as "Launch error: …":
//  - mlx and vllm load a model directory (proxy_validate.cpp,
//    proxy_validate_vllm.cpp): a .gguf is "MLX model directory not found".
//  - llama loads a .gguf file and checks its header (proxy_validate_gguf.cpp),
//    so an MLX or vLLM directory fails there.
// Only a path can be judged. A bare catalogue name ("Phi-4-mini") is resolved
// by the proxy, and an agent with no backend takes its model's own at Launch.

const isGguf = (model) => /\.gguf$/i.test(model);
const labelOf = (id) => BACKENDS.find((b) => b.id === id)?.label || id;

// Where to get models for a backend when none are installed.
const FETCH_HINT = {
  mlx: 'bash ccc_scripts/mlx-models.sh',
  vllm: 'bash ccc_scripts/vllm-models.sh',
  llama: 'bash ccc_scripts/models_hf.sh',
};

/** The reason `backend` cannot load `model`, or '' when it can (or can't be told). */
export function modelBackendProblem(backend, model) {
  const id = normalizeBackend(backend);
  if (!id || typeof model !== 'string' || !model.includes('/')) return '';
  if ((id === 'mlx' || id === 'vllm') && isGguf(model)) {
    return `${labelOf(id)} loads a model directory, not a .gguf file.`;
  }
  if (id === 'llama' && !isGguf(model)) {
    return `${labelOf(id)} loads a .gguf file, not a model directory.`;
  }
  return '';
}

/** Scanned models ({ name, path, backend }) that `backend` can load. */
export function modelsForBackend(backend, models) {
  const id = normalizeBackend(backend);
  return (Array.isArray(models) ? models : []).filter(
    (m) => m && typeof m === 'object' && normalizeBackend(m.backend) === id && (m.path || m.name),
  );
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

/** Problems grouped by backend: [{ backend, message, names }], one per backend. */
export function groupBackendProblems(problems) {
  const by = new Map();
  (problems || []).forEach((p) => {
    if (!by.has(p.backend)) by.set(p.backend, { backend: p.backend, message: p.message, names: [] });
    by.get(p.backend).names.push(p.name);
  });
  return [...by.values()];
}

/** Every agent whose backend cannot load its model: [{ name, backend, message }]. */
export function rosterBackendProblems(agents) {
  return (Array.isArray(agents) ? agents : []).flatMap((a) => {
    const message = modelBackendProblem(a?.backend, a?.model);
    return message ? [{ name: a.name, backend: normalizeBackend(a.backend), message }] : [];
  });
}
