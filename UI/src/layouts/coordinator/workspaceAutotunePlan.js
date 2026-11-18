// Edits to the one auto-tune plan Apply sends. There is no second plan:
// each change returns the next version of the same object shape.
import { MIN_CONTEXT, CTX_STEP } from './coordinatorAutotune';
import { REASON_ALREADY_UNDER, REASON_EMPTY, REASON_NO_SMALLER } from './coordinatorAutotuneGate';

const agentName = (plan, agents, agentId) => (
  plan.from?.[agentId]?.name
  || (agents || []).find((a) => a.id === agentId)?.name
  || agentId
);

function withoutError(plan, agentId) {
  const errors = { ...(plan.errors || {}) };
  delete errors[agentId];
  return errors;
}

export function commitProposal(plan, { agentId, field, value, models, agents }) {
  const name = agentName(plan, agents, agentId);
  const base = plan || { tuned: {}, from: {}, errors: {} };
  const fail = (message) => ({
    plan: { ...base, errors: { ...(base.errors || {}), [agentId]: message } },
    error: message,
  });

  if (field === 'context') {
    const n = Number(value);
    if (!Number.isFinite(n) || n < MIN_CONTEXT || n % CTX_STEP !== 0) {
      return fail(
        `proposed context for ${name} must be a multiple of ${CTX_STEP} and at least ${MIN_CONTEXT}`,
      );
    }
    const tuned = {
      ...(base.tuned || {}),
      [agentId]: { ...(base.tuned?.[agentId] || {}), context: n },
    };
    return { plan: { ...base, tuned, errors: withoutError(base, agentId) } };
  }

  if (field === 'model') {
    const known = (models || []).some((m) => m && (m.path === value || m.name === value));
    if (!known) return fail(`proposed model for ${name} is not in the catalogue scan`);
    const tuned = {
      ...(base.tuned || {}),
      [agentId]: { ...(base.tuned?.[agentId] || {}), model: value },
    };
    return { plan: { ...base, tuned, errors: withoutError(base, agentId) } };
  }

  return fail(`proposed field ${field} for ${name} is not tunable`);
}

export function dropFromPlan(plan, agentId) {
  const tuned = { ...(plan?.tuned || {}) };
  const from = { ...(plan?.from || {}) };
  delete tuned[agentId];
  delete from[agentId];
  const empty = Object.keys(tuned).length === 0;
  return {
    ...plan,
    tuned,
    from,
    errors: withoutError(plan || {}, agentId),
    reason: empty ? REASON_EMPTY : plan?.reason,
    alreadyUnder: empty ? false : plan?.alreadyUnder,
  };
}

export function appendToPlan(plan, agents, agentId) {
  const agent = (agents || []).find((a) => a.id === agentId);
  if (!agent) {
    return { plan, error: `append agent ${agentId} is not in the workspace roster` };
  }
  if (plan?.tuned?.[agentId]) {
    return { plan, error: `${agent.name} is already in the auto-tune plan` };
  }
  const entry = {};
  if (agent.context != null) entry.context = agent.context;
  if (agent.model) entry.model = agent.model;
  const clear = new Set([REASON_ALREADY_UNDER, REASON_EMPTY, REASON_NO_SMALLER]);
  return {
    plan: {
      ...plan,
      tuned: { ...(plan?.tuned || {}), [agentId]: entry },
      from: {
        ...(plan?.from || {}),
        [agentId]: { name: agent.name, context: agent.context, model: agent.model },
      },
      reason: clear.has(plan?.reason) ? null : plan?.reason,
      alreadyUnder: false,
      feasible: true,
    },
  };
}
