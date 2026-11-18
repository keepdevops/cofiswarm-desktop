// Content signatures for the Coordinator wizard's auto-tune state. Pure and
// React-free so they are unit-testable and cheap to recompute every render.
//
// These exist because the auto-tune panel had no way to know its plan had gone
// stale. `tunedPlan` was a snapshot of a computed plan carrying no record of
// WHAT it was computed from, so nothing could invalidate it: delete an agent and
// the advisor kept rendering a table naming the agent that had just been
// removed. Stamping the plan with planSignature() and dropping it when the
// signature drifts is what fixes that.
//
// The field lists mirror riskInputsFor() in coordinatorAutotune.js — exactly the
// inputs that feed computeRiskEstimate, and nothing else. Fields that do NOT
// change the memory projection are deliberately excluded, because including them
// would clear the table for a cosmetic edit:
//   x, y         — moveNode writes these through setAgents on every drag frame
//   role         — the system prompt has no bearing on KV or weights
//   temperature  — likewise
const agentBase = (a) =>
  `${a.id}|${a.name}|${a.model || ''}|${a.backend || ''}|${a.ctx_cap ?? ''}`;

/**
 * Catalogue signature. size_bytes is included so a model re-quantised in place
 * (same path, different weight) invalidates too — modelWeightRam reads
 * size_bytes when present, so that swap really does move the projection.
 */
export function modelsSignature(models) {
  return (models || [])
    .filter((m) => m && (m.path || m.name))
    .map((m) => `${m.path || m.name}@${m.size_bytes || 0}`)
    .sort()
    .join(',');
}

/**
 * Trigger key for the AUTO-FILL pass (autofillContexts).
 *
 * `context` is deliberately absent. That is the invariant the fill effect has
 * always depended on: keyed on membership, NOT on context values, so a user's
 * manual context edit can never re-trigger the fill and clobber itself. The old
 * key was the sorted NAME set, which upheld that invariant but was too narrow —
 * swapping an agent's model changes the memory budget by gigabytes and left the
 * survivors' contexts untouched. model/backend/ctx_cap/catalogue all move the
 * budget, so they belong here; context does not.
 *
 * ctx_cap is safe in both directions: autofillContexts only ever RAISES context
 * (Math.min(ceiling, Math.max(perAgentCtx, grown))), so lowering a cap yields no
 * write, and raising one grows toward the new ceiling — the user's evident intent.
 */
export function fillSignature(agents, models) {
  const roster = (agents || []).map(agentBase).sort().join('|');
  return `${roster}#${modelsSignature(models)}`;
}

/**
 * Stamp for the sticky `tunedPlan`. Same fields as fillSignature PLUS context
 * and flash_attn — a plan describes concrete context values, so once any of them
 * moves the table no longer describes the roster and must be dropped.
 *
 * applyAutotune stamps the POST-apply roster, so a plan survives its own write
 * and dies on the next edit.
 */
export function planSignature(agents, models) {
  const roster = (agents || [])
    .map((a) => `${agentBase(a)}|${a.context ?? ''}|${a.flash_attn ? 1 : 0}`)
    .sort()
    .join('|');
  return `${roster}#${modelsSignature(models)}`;
}

/**
 * Ids of agents whose model is not in the scanned catalogue. Such an agent is
 * charged modelWeightRam's 8B FALLBACK_SIZE_B, so the projection — and every
 * auto-tune decision built on it — is a guess, and the launch will fail the
 * agent as unresolved. EditAgentModal deliberately keeps an unknown path
 * selectable, so nothing else in the UI surfaces this.
 *
 * Returns an empty Set for an empty catalogue: during boot, offline, or a failed
 * scan every agent would otherwise be flagged at once.
 */
export function unknownModels(agents, models) {
  const known = new Set();
  for (const m of models || []) {
    if (!m) continue;
    if (m.path) known.add(m.path);
    if (m.name) known.add(m.name);
  }
  if (known.size === 0) return new Set();
  return new Set((agents || [])
    .filter((a) => a.model && !known.has(a.model))
    .map((a) => a.id));
}
