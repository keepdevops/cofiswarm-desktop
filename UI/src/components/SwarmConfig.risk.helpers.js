import { shortName } from './SwarmConfig.helpers';
import { parseModelSizeBillions, agentGroupKey } from './SwarmConfig.layoutHelpers';

// ── KV cache cost ────────────────────────────────────────────────────────────
// Per-1k-token KV in GB, derived from transformer geometry rather than fitted:
//
//   bytes/token = 2 (K and V) × layers × kv_heads × head_dim × 2 (f16 cache)
//
// Worked from the real configs of the model families this app ships (all modern
// GQA with 8 KV heads):
//
//   Llama-3.2-1B    16 layers, head_dim  64 →  32 KB/tok → 0.031 GB/1k
//   Llama-3.2-3B    28 layers, head_dim 128 → 112 KB/tok → 0.107 GB/1k
//   Llama-3.1-8B    32 layers, head_dim 128 → 128 KB/tok → 0.122 GB/1k
//   Qwen2.5-14B     48 layers, head_dim 128 → 192 KB/tok → 0.183 GB/1k
//   Codestral-22B   56 layers, head_dim 128 → 224 KB/tok → 0.214 GB/1k
//   Llama-3.1-70B   80 layers, head_dim 128 → 320 KB/tok → 0.305 GB/1k
//
// The previous table (0.02 / 0.04 / 0.08 / 0.13) was 3–5× low at every size —
// measured against a live Llama-3.2-3B server at 16384 ctx it under-charged KV
// by ~1.7 GB, which is exactly how a roster projects LOW and then OOMs.
//
// Cache dtype IS a term in that formula, so flash_attn is modelled below rather
// than left as slack: proxy_configure_spawn_args.h boots a flash_attn server
// with --cache-type-k/v q8_0, which is 1 byte per element instead of f16's 2.
// Known under-estimate: gemma-2-9b has head_dim 256, so its true rate is ~0.32 —
// far above its size bracket. Size alone cannot see that.
const KV_GB_PER_1K_BY_SIZE = [
  { minB: 30, gb: 0.30 },
  { minB: 20, gb: 0.21 },
  { minB: 13, gb: 0.18 },
  { minB: 7,  gb: 0.12 },
  { minB: 2,  gb: 0.11 },
  { minB: 0,  gb: 0.03 },
];
// Unknown size leans to the 7–9B rate: the common case, and erring high is safe.
const KV_GB_PER_1K_UNKNOWN = 0.12;
// vLLM preallocates a paged KV pool rather than growing per token, and pays
// block-padding on top of the same f16 geometry. Same shape, ~15% more — the
// figure memory_utils.mode_memory_weight_scale() already uses for vLLM.
const VLLM_KV_OVERHEAD = 1.15;
// q8_0 K/V is ~1.06 bytes per element against f16's 2, which suggests 0.53 —
// but measured on a live 3B server at 16384 ctx the anonymous footprint went
// 1.69 GB → 1.11 GB, a factor of 0.66: some attention buffers stay f16. Use the
// measurement, rounded up, rather than the theory.
const Q8_CACHE_FACTOR = 0.65;

export function kvGbPer1kTokens(modelSizeB, engine, flashAttn = false) {
  // Geometry is set by the model, not the runtime: a 3B has the same cache
  // whether llama.cpp or MLX holds it. Only vLLM's pool allocator differs.
  const base = modelSizeB === null
    ? KV_GB_PER_1K_UNKNOWN
    : KV_GB_PER_1K_BY_SIZE.find((t) => modelSizeB >= t.minB).gb;
  const rate = engine === 'vllm' ? base * VLLM_KV_OVERHEAD : base;
  // flash_attn only quantises the cache on the llama.cpp path (see
  // build_llama_args); MLX and vLLM manage their own and are unaffected.
  return (flashAttn && engine !== 'vllm' && engine !== 'mlx')
    ? rate * Q8_CACHE_FACTOR : rate;
}

// ── Fixed per-server cost ────────────────────────────────────────────────────
// KV is not the whole non-weight cost. Each llama-server also holds its runtime,
// compute graph and per-slot batch buffers, and none of that shrinks when you
// lower context — so it CANNOT be folded into the per-token rate above without
// making the auto-tuner believe trimming context frees it.
//
// Calibrated against two live servers on a 12 GB Linux host (anonymous RSS minus
// the mmap'd weights):
//   3B, 8 slots, 16384 ctx → 3.01 GB measured; 1.75 KV + 1.15 overhead = 2.90
//   1B, 1 slot,   2048 ctx → 0.52 GB measured; 0.06 KV + 0.45 overhead = 0.51
export const SERVER_BASE_GB     = 0.35; // runtime + compute graph
export const SERVER_PER_SLOT_GB = 0.10; // per --parallel slot batch buffers

// Proxy default for PortGroup.ctx_cap (proxy_configure_internal.h). A server's
// total window is context × slots clamped to the MIN ctx_cap across its agents.
export const DEFAULT_CTX_CAP = 65536;

export function serverOverheadGb(parallel) {
  return SERVER_BASE_GB + SERVER_PER_SLOT_GB * Math.max(1, parallel);
}

/** Build the agent → group map from selected roles + models. */
export function buildRiskGroups(roles, selected, roleModels, models) {
  const groups = {};
  let readyAgents = 0;
  for (const role of (Array.isArray(roles) ? roles : [])) {
    if (!selected.has(role.name)) continue;
    const modelPath = roleModels[role.name];
    if (!modelPath) continue;
    readyAgents += 1;
    const modelMeta   = models.find(m => m.path === modelPath);
    const agentEngine = modelMeta?.backend || role.backend || role.engine || 'llama';
    const key         = agentGroupKey(agentEngine, modelPath, role.server_group);
    const roleContext = Number(role.context) > 0 ? Number(role.context) : 2048;
    if (!groups[key]) {
      groups[key] = { key, engine: agentEngine, modelPath,
        modelLabel: shortName(modelPath), agents: [], maxContext: roleContext,
        flashAttn: false, ctxCap: DEFAULT_CTX_CAP };
    }
    const roleCap = Number(role.ctx_cap);
    if (roleCap > 0) groups[key].ctxCap = Math.min(groups[key].ctxCap, roleCap);
    groups[key].agents.push(role.name);
    groups[key].maxContext = Math.max(groups[key].maxContext, roleContext);
    // One server per group, one --flash-attn flag: the proxy turns it on for the
    // whole server if ANY folded agent asks for it (proxy_configure_ports_assign
    // merge_group), so the cheaper q8_0 cache applies to every slot on it.
    if (role.flash_attn) groups[key].flashAttn = true;
  }
  return { groups, readyAgents };
}

/** Score each group (KV GB, warnings, riskLevel). */
export function scoreGroups(groups, models) {
  return Object.values(groups).map(g => {
    const parallel    = g.agents.length;
    const perAgentCtx = g.maxContext;
    // Charge the window the proxy actually allocates, not the raw product.
    const ctxCap      = g.ctxCap > 0 ? g.ctxCap : DEFAULT_CTX_CAP;
    const rawCtx      = Math.min(perAgentCtx * parallel, ctxCap);
    const modelSizeB  = parseModelSizeBillions(g.modelPath);
    const kvRate      = kvGbPer1kTokens(modelSizeB, g.engine, g.flashAttn);
    const kvGb        = (rawCtx / 1024) * kvRate;
    // Per-group model-weight RAM, mirroring modelWeightRam() so the panel's
    // "Drop → reclaims" math sums back to the gate's totals. Dropping a group's
    // last agent unloads its server, freeing weights + this group's KV.
    const weightGb    = (modelSizeB ?? FALLBACK_SIZE_B) * Q4_GB_PER_B;
    const reclaimGb   = weightGb + kvGb;
    const warnings    = [];
    let   riskLevel   = 'ok';
    if (g.engine === 'mlx' && parallel >= 2) {
      warnings.push('MLX serializes requests — high latency under parallel load');
      riskLevel = 'warn';
    }
    if (g.engine === 'vllm' && modelSizeB !== null && modelSizeB >= 14 && parallel >= 3) {
      warnings.push('vLLM 14B+ high parallel');
      riskLevel = 'block';
    }
    return { ...g, parallel, perAgentCtx, effectiveCtx: rawCtx, rawCtx, ctxCap,
             capped: perAgentCtx * parallel > ctxCap, modelSizeB, kvRate, kvGb,
             weightGb, reclaimGb, overheadGb: serverOverheadGb(parallel),
             score: kvGb, warnings, riskLevel };
  });
}

// Conservative Q4 bytes-per-parameter including metadata/header overhead
const Q4_GB_PER_B = 0.55;
const FALLBACK_SIZE_B = 8; // assume 8B when size can't be parsed

/**
 * Estimate model weight RAM for all engine groups.
 * Uses size_bytes from metadata when available, otherwise derives from
 * model size in billions via Q4 heuristic. Each group = one server instance,
 * so shared models (same path + engine) are counted once.
 */
export function modelWeightRam(groups, models) {
  return Object.values(groups).reduce((sum, g) => {
    const meta = models.find(m => m.path === g.modelPath);
    if (meta?.size_bytes > 0) return sum + meta.size_bytes / 1e9;
    const sizeB = parseModelSizeBillions(g.modelPath);
    return sum + (sizeB ?? FALLBACK_SIZE_B) * Q4_GB_PER_B;
  }, 0);
}

/** Sum MLX model weight RAM from size_bytes (kept for backward compat). */
export function mlxModelRam(groups, models) {
  return Object.values(groups)
    .filter(g => g.engine === 'mlx')
    .reduce((sum, g) => {
      const meta = models.find(m => m.path === g.modelPath);
      return sum + (meta?.size_bytes > 0 ? meta.size_bytes / 1e9 : 0);
    }, 0);
}
