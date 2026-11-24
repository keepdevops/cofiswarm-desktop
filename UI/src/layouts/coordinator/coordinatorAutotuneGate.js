// When the host memory map may drive auto-tune, and the three empty outcomes
// the Workspace table has to keep distinct. The 12 GB fallback in the risk
// estimator is not a map — planning waits until a real reading is in.

export const MIN_CONTEXT = 1024;
export const CTX_STEP = 256;

export const REASON_MAP_NOT_IN = 'map not in yet';
export const REASON_ALREADY_UNDER = 'already within budget';
export const REASON_NO_SMALLER = 'no smaller model';
export const REASON_EMPTY = 'no agents left in the plan';

export function memoryMapReady(hostMemory) {
  return !!(hostMemory && hostMemory.ok === true
    && Number.isFinite(hostMemory.total_gb) && hostMemory.total_gb > 0);
}

export function mapNotInPlan() {
  return {
    feasible: false,
    alreadyUnder: false,
    tuned: {},
    from: {},
    errors: {},
    reason: REASON_MAP_NOT_IN,
    advice: [REASON_MAP_NOT_IN],
    beforeGb: null,
    afterGb: null,
    targetGb: null,
    ramTotalGb: null,
    perGroupChanges: [],
    modelSwapCount: 0,
  };
}

const HIDDEN = new Set([REASON_MAP_NOT_IN, REASON_ALREADY_UNDER, REASON_NO_SMALLER, REASON_EMPTY]);

/** Agent ids that should render as plan rows. Empty reasons stay row-less. */
export function planRowIds(plan) {
  if (!plan || HIDDEN.has(plan.reason)) return [];
  return Object.keys(plan.tuned || {});
}

export function canApplyAutotune(plan, mapReady = true) {
  if (!mapReady || !plan || HIDDEN.has(plan.reason)) return false;
  const ids = planRowIds(plan);
  if (ids.length === 0) return false;
  return !ids.some((id) => plan.errors && plan.errors[id]);
}
