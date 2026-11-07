// Agent edits saved in the Edit dialog but not launched yet. They live in this
// browser only, so a reload keeps them; a successful Launch or Discard clears
// them. Pure helpers: no React, and every storage failure is logged.

export const AGENT_DRAFT_KEY = 'cofiswarm.agentEdits.v1';

// What the Edit dialog changes. Node positions are deliberately left out:
// dragging a node on the canvas is not a roster edit.
const EDIT_KEYS = ['name', 'model', 'backend', 'context', 'ctx_cap', 'temperature', 'role', 'description'];

const blank = (v) => v === undefined || v === null || v === '';
const sameEdits = (a, b) => EDIT_KEYS.every((k) => (
  (blank(a[k]) && blank(b[k])) || a[k] === b[k]
));

/** How many agents differ from the base: changed, added or removed. */
export function countAgentEdits(base, agents) {
  const baseById = new Map((base || []).map((a) => [a.id, a]));
  const ids = new Set((agents || []).map((a) => a.id));
  const changed = (agents || []).filter((a) => {
    const was = baseById.get(a.id);
    return !was || !sameEdits(was, a);
  }).length;
  const removed = (base || []).filter((a) => !ids.has(a.id)).length;
  return changed + removed;
}

/** Lay stored edits over a fresh roster. The fresh agent keeps everything else. */
export function applyAgentDraft(seeded, draft) {
  const seedById = new Map(seeded.map((a) => [a.id, a]));
  return draft.map((d) => {
    const seed = seedById.get(d.id);
    if (!seed) return d;
    const out = { ...seed };
    for (const k of EDIT_KEYS) out[k] = d[k];
    return out;
  });
}

const validDraft = (v) => Array.isArray(v) && v.length > 0 && v.every((a) => (
  a && typeof a === 'object' && typeof a.id === 'string'
    && typeof a.name === 'string' && a.name !== '' && typeof a.model === 'string'
));

export function clearAgentDraft() {
  try {
    localStorage.removeItem(AGENT_DRAFT_KEY);
  } catch (err) {
    console.error('agentDrafts: could not clear the stored edits:', err);
  }
}

/** The stored edits, or null. A corrupt draft is logged and removed. */
export function loadAgentDraft() {
  try {
    const raw = localStorage.getItem(AGENT_DRAFT_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    if (validDraft(parsed)) return parsed;
    console.error('agentDrafts: ignoring stored edits with an unexpected shape');
  } catch (err) {
    console.error('agentDrafts: could not read the stored edits:', err);
  }
  clearAgentDraft();
  return null;
}

export function saveAgentDraft(agents) {
  try {
    localStorage.setItem(AGENT_DRAFT_KEY, JSON.stringify(agents));
    return true;
  } catch (err) {
    console.error('agentDrafts: could not store the edits; a reload will lose them:', err);
    return false;
  }
}
