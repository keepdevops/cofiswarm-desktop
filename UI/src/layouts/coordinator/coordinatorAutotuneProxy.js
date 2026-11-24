// Display shape of POST /api/configure/autotune. No sizing: the proxy already
// decided `tuned`. This only groups those changes for the advisor table.

import { shortName } from '../../components/SwarmConfig.helpers';
import {
  mapNotInPlan, REASON_ALREADY_UNDER, REASON_MAP_NOT_IN, REASON_NO_SMALLER, REASON_EMPTY,
} from './coordinatorAutotuneGate';

export function planFromProxy(agents, body) {
  if (!body) return { ...mapNotInPlan(), fromProxy: true };
  const tuned = body.tuned || {};
  const from = {};
  const perGroupChanges = [];
  for (const a of agents || []) {
    const change = tuned[a.id];
    if (!change) continue;
    from[a.id] = { name: a.name, context: a.context, model: a.model };
    const swapped = change.model != null && change.model !== a.model;
    perGroupChanges.push({
      modelLabel: shortName(change.model || a.model),
      engine: a.backend || '',
      fromCtx: a.context,
      toCtx: change.context != null ? change.context : a.context,
      agents: [a.name],
      fromModel: swapped ? shortName(a.model) : null,
      toModel: swapped ? shortName(change.model) : null,
    });
  }
  const reason = body.reason || '';
  const alreadyUnder = reason === REASON_ALREADY_UNDER;
  const waiting = reason === REASON_MAP_NOT_IN;
  const empty = reason === REASON_EMPTY;
  const gb = Number(body.landing_gb);
  return {
    fromProxy: true,
    tuned,
    from,
    errors: {},
    feasible: !waiting && !empty && reason !== REASON_NO_SMALLER,
    alreadyUnder,
    reason,
    advice: reason === REASON_NO_SMALLER
      ? ['The proxy could not fit this roster by lowering context or swapping to a smaller model.']
      : [],
    beforeGb: Number.isFinite(gb) ? gb : null,
    afterGb: Number.isFinite(gb) ? gb : null,
    targetGb: null,
    ramTotalGb: null,
    perGroupChanges,
    modelSwapCount: perGroupChanges.filter((c) => c.toModel).length,
    band: body.band,
  };
}
