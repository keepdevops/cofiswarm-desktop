// Pure helpers and constants extracted from SwarmConfig.js.
// No React, no I/O — every export is deterministic given its inputs so it can
// be tested in isolation and reused by sibling modules (risk, deploy).

export const shortName = p => p.replace(/\.gguf$/, '').split('/').pop();

export const PROFILE_CUSTOM   = 'custom';
export const PROFILE_SAFE     = 'safe';

// Layout + profile + model helpers — re-exported for callers that import from here
export { parseModelSizeBillions, computeLayout, chooseModelForRole } from './SwarmConfig.layoutHelpers';
