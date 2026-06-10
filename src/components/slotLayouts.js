// Slot-layout presets — toggle the roster between two benchmarked shapes:
//   • 6-model "spread": agents fan across many models (incl. fast small ones),
//     so parallel load is distributed → best aggregate throughput / p50 latency.
//   • 3-model "consolidated": agents pile onto fewer, larger models → frees
//     model-weight memory (~7.5GB) at the cost of latency under heavy concurrency.
// Each layout maps a role → a model token matched (case-insensitive substring)
// against the available model paths, so it degrades gracefully if a model is
// missing rather than hard-failing.

export const SLOT_LAYOUT_6 = 'layout6';
export const SLOT_LAYOUT_3 = 'layout3';

export const SLOT_LAYOUTS = [
  [SLOT_LAYOUT_6, '6-Model'],
  [SLOT_LAYOUT_3, '3-Model'],
];

// role → model token (lower-cased substring of the model path/basename)
const LAYOUTS = {
  [SLOT_LAYOUT_6]: {
    architect: 'qwen2.5-14b', optimizer: 'qwen2.5-14b', synthesis: 'qwen2.5-14b',
    database: 'coder-7b', debugger: 'coder-7b', programmer: 'coder-7b',
    frontend: 'gemma-2-9b', reviewer: 'gemma-2-9b', security: 'gemma-2-9b',
    foreman: 'meta-llama-3.1-8b', tester: 'meta-llama-3.1-8b',
    scout: 'gemma-2-2b',
    'mlx-scout': 'llama-3.2-1b',
  },
  [SLOT_LAYOUT_3]: {
    architect: 'qwen2.5-14b', foreman: 'qwen2.5-14b', optimizer: 'qwen2.5-14b',
    synthesis: 'qwen2.5-14b', reviewer: 'qwen2.5-14b', security: 'qwen2.5-14b',
    database: 'coder-7b', debugger: 'coder-7b', programmer: 'coder-7b', frontend: 'coder-7b',
    scout: 'meta-llama-3.1-8b', tester: 'meta-llama-3.1-8b', 'mlx-scout': 'meta-llama-3.1-8b',
  },
};

export function isSlotLayout(id) {
  return id === SLOT_LAYOUT_6 || id === SLOT_LAYOUT_3;
}

/**
 * Resolve a slot layout against the live roster + available models.
 * @returns {{ selected: Set<string>, roleModels: Record<string,string> }}
 *   Roles whose model token has no matching available model are skipped
 *   (left unselected) rather than assigned a wrong model.
 */
export function resolveSlotLayout(layoutId, roles, models) {
  const map = LAYOUTS[layoutId] || {};
  const roleNames = new Set(roles.map(r => r.name));
  const selected = new Set();
  const roleModels = {};
  for (const [role, token] of Object.entries(map)) {
    if (!roleNames.has(role)) continue;
    const match = models.find(m => String(m.path).toLowerCase().includes(token));
    if (match) {
      selected.add(role);
      roleModels[role] = match.path;
    }
  }
  return { selected, roleModels };
}
