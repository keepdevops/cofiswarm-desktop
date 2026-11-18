// Builds the deploy roster from the wizard's execution-graph nodes.
//
// The Coordinator graph is the source of truth for what runs: every node on the
// canvas should be spawned, whether it mirrors a live brew role or was added in
// the wizard. Nodes whose name matches an existing role reuse that role's
// definition (with wizard edits to model, context, temperature, prompt and backend
// layered on); brand-new nodes get a
// synthesized role backed by an existing scanned model (the proxy folds agents
// onto one server per model, so no new server is provisioned).
//
// Pure function — no React, no I/O — so it can be unit-tested in isolation.

import { normalizeBackend, DEFAULT_BACKEND, seedRolePrompt } from './coordinatorData';

const num = (v) => (Number(v) > 0 ? Number(v) : undefined);

// Fallback KV/context window for a brand-new wizard node that didn't specify
// one. Every spawned agent MUST carry a context (the proxy rejects agents
// without it, 400), so a synthesized node can't be left without it. 4096 is a
// modest default that fits alongside the existing roster on a single GPU.
const DEFAULT_NODE_CONTEXT = 4096;

/**
 * @param {Array}  roles       live brew roles ({ name, model, engine, system_prompt, ... })
 * @param {Array}  wizardAgents graph nodes ({ id, name, model, role, backend, context, ctx_cap })
 * @param {Object} roleModels  name -> model path (defaults for existing roles)
 * @param {Array}  catalog     scanned models ({ name, path, backend })
 * @returns {{ roles, selected:Set<string>, mergedModels:Object,
 *            agentOverrides:Object, unresolved:string[] }}
 *   `unresolved` names new nodes whose model doesn't resolve to a scanned path;
 *   the caller must fail loudly rather than deploy them (bare names fail MLX/
 *   llama validation server-side).
 */
export function buildDeployRoster(roles, wizardAgents, roleModels = {}, catalog = []) {
  const roleByName = new Map((roles || []).map((r) => [r.name, r]));
  const catalogPaths = new Set(
    (catalog || []).map((m) => m && (m.path || m.name)).filter(Boolean));

  const outRoles = [...(roles || [])];
  const selected = new Set();
  const mergedModels = { ...roleModels };
  const agentOverrides = {};
  const unresolved = [];

  for (const a of wizardAgents || []) {
    if (!a || !a.name) continue;
    selected.add(a.name);
    if (a.model) mergedModels[a.name] = a.model;

    const overrides = {};
    if (num(a.context) !== undefined) overrides.context = num(a.context);
    if (num(a.ctx_cap) !== undefined) overrides.ctx_cap = num(a.ctx_cap);
    // Temperature: 0 is a valid (deterministic) setting, so it can't use the
    // `> 0` num() guard — accept any finite value.
    if (a.temperature != null && Number.isFinite(Number(a.temperature)))
      overrides.temperature = Number(a.temperature);
    const existing = roleByName.get(a.name);
    // Cleared in the dialog: an undefined override removes the role's own value,
    // since JSON leaves it out. Context stays, because the proxy requires one.
    if (existing?.temperature != null && a.temperature == null) overrides.temperature = undefined;
    if (existing?.ctx_cap != null && a.ctx_cap == null) overrides.ctx_cap = undefined;
    if (a.context_pinned === true && existing?.context_pinned !== true) overrides.context_pinned = true;
    if (a.description !== undefined && a.description !== (existing?.description || '')) {
      overrides.description = a.description;
    }

    // Prompt and backend count only when they differ from what the agent started
    // with: the role's own values, or for a new node its model's catalogue entry.
    // Otherwise an untouched agent keeps its definition and its model's backend.
    const chosenBackend = normalizeBackend(a.backend);
    const seedBackend = existing
      ? normalizeBackend(existing.engine || existing.backend) || DEFAULT_BACKEND
      : normalizeBackend((catalog || []).find((m) => m?.path === a.model)?.backend);
    if (chosenBackend && chosenBackend !== seedBackend) {
      overrides.backend = chosenBackend;
      overrides.engine = chosenBackend;
    }
    if (existing && a.role?.trim() && a.role !== seedRolePrompt(existing)) {
      overrides.system_prompt = a.role;
    }
    if (Object.keys(overrides).length) agentOverrides[a.name] = overrides;

    if (existing) continue; // existing role — reuse its definition

    // New node: must run on a real scanned model path, else fail loudly.
    if (!a.model || !catalogPaths.has(a.model)) {
      unresolved.push(a.name);
      continue;
    }
    outRoles.push({
      name: a.name,
      model: a.model,
      engine: normalizeBackend(a.backend) || DEFAULT_BACKEND,
      backend: normalizeBackend(a.backend) || DEFAULT_BACKEND,
      system_prompt: a.role?.trim() ? a.role : `${a.name} agent`,  // never blank
      context: overrides.context !== undefined ? overrides.context : DEFAULT_NODE_CONTEXT,
      ...(overrides.ctx_cap !== undefined ? { ctx_cap: overrides.ctx_cap } : {}),
      ...(overrides.temperature !== undefined ? { temperature: overrides.temperature } : {}),
    });
  }

  return { roles: outRoles, selected, mergedModels, agentOverrides, unresolved };
}
