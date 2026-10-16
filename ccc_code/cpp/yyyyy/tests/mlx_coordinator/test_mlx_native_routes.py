"""Static assertions over the native C++ MLX coordinator sources.

Every test here reads a file under cpp_core/src and asserts on its contents.
Nothing in this module makes a network call, so it runs identically on every
platform and needs no coordinator, no fixtures and no third-party imports.

History: this file used to also carry live /api/mlx/* contract tests and the
MS-70..MS-91 UI-artifact assertions. Both sets were removed in Aug 2026 —
the live ones needed a coordinator built with MATRIX_MLX_NATIVE_COORD=1
(Apple-Silicon-only, and unreachable from the cmake build entirely), and the
MS-70..MS-91 set asserted on UI files that are absent from this repo. Recover
them from git history if the MLX native coordinator is ever revived.
"""
from __future__ import annotations


def test_mlx_routes_absent_without_flag_documented():
    """Static assertion: coordinator_routes.cpp gates registration on the flag."""
    import pathlib
    src = (
        pathlib.Path(__file__).resolve().parents[2]
        / "cpp_core/src/coordinator_routes.cpp"
    ).read_text()
    assert "MATRIX_MLX_NATIVE_COORD" in src, (
        "coordinator_routes.cpp must guard MLX registration with "
        "#ifdef MATRIX_MLX_NATIVE_COORD"
    )
    assert "register_coordinator_routes_mlx" in src, (
        "coordinator_routes.cpp must call register_coordinator_routes_mlx"
    )


def test_mlx_route_header_has_port_mutex():
    """Static assertion: coordinator_routes_mlx.h exports the per-port mutex."""
    import pathlib
    src = (
        pathlib.Path(__file__).resolve().parents[2]
        / "cpp_core/src/coordinator_routes_mlx.h"
    ).read_text()
    assert "port_mutex" in src, (
        "coordinator_routes_mlx.h must define mlx_coordinator::port_mutex"
    )
    assert "std::mutex" in src, (
        "coordinator_routes_mlx.h must use std::mutex for per-port serialisation"
    )


def test_all_parity_routes_have_stubs():
    """Static assertion: all routes from the parity matrix have stub handlers."""
    import pathlib
    src = (
        pathlib.Path(__file__).resolve().parents[2]
        / "cpp_core/src/coordinator_routes_mlx.cpp"
    ).read_text()
    routes = [
        "/api/mlx/submit",
        "/api/mlx/stream",
        "/api/mlx/health",
        "/api/mlx/pressure",
        "/api/mlx/agents",
        "/api/mlx/modes",
        "/api/mlx/modes/active",
        "/api/mlx/session/clear",
    ]
    for route in routes:
        assert route in src, f"Stub missing for route: {route}"


# ---------------------------------------------------------------------------
# MS-148: connection pool + SSE parser static assertions
# ---------------------------------------------------------------------------

def test_ms148_stream_mlx_uses_sse_parser():
    """MS-148: agent_stream_llama.h must define stream_mlx (SSE streaming)."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/agent_stream_llama.h").read_text()
    assert "stream_mlx" in src and "stream=true" in src, (
        "agent_stream_llama.h must define stream_mlx with stream=true"
    )
    assert "drain_frames" in src, (
        "stream_mlx must use sse::drain_frames for incremental token delivery"
    )
    assert "stream_pool_checkout" in src, (
        "stream_mlx must use stream_pool_checkout for connection reuse"
    )
    assert "stream_pool_checkin" in src, (
        "stream_mlx must return connections to stream pool on success"
    )
    assert "record_completion" in src, (
        "stream_mlx must call agent_inflight::record_completion for EMA telemetry"
    )


def test_ms148_stream_agent_routes_mlx_to_stream_mlx():
    """MS-148: agent_stream.cpp must call stream_mlx (not stream_mlx_oneshot)."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/agent_stream.cpp").read_text()
    assert "stream_mlx(" in src, (
        "agent_stream.cpp must dispatch MLX to stream_mlx (SSE streaming)"
    )
    # stream_mlx is the call; stream_mlx_oneshot may appear as a comment reference
    assert "return stream_mlx(" in src, (
        "stream_agent must return stream_mlx(...) for non-llama engines"
    )


def test_ms148_health_uses_connection_pool():
    """MS-148: health endpoint must use pool_checkout/pool_checkin."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_mlx.cpp").read_text()
    # Health endpoint section
    health_section = src[src.index("/api/mlx/health"):]
    assert "pool_checkout" in health_section, (
        "health endpoint must use pool_checkout for keep-alive connection reuse"
    )
    assert "pool_checkin" in health_section, (
        "health endpoint must return connections via pool_checkin"
    )


# ---------------------------------------------------------------------------
# MS-69 Phase B — RSS publish hooks in model_registry_embed.cpp
# ---------------------------------------------------------------------------

def test_ms69b_rss_header_included():
    """MS-69B: model_registry_embed.cpp must include rss_generator.h."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/model_registry_embed.cpp").read_text()
    assert '#include "rss_generator.h"' in src, (
        "model_registry_embed.cpp must include rss_generator.h for RSS hooks"
    )


def test_ms69b_publish_on_first_load():
    """MS-69B: note_generation() must publish an RSS event on first model load (gen_calls==0)."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/model_registry_embed.cpp").read_text()
    assert "first_load" in src, (
        "note_generation must detect first load via gen_calls==0"
    )
    assert "MLX model loaded:" in src, (
        "note_generation must publish 'MLX model loaded:' RSS event"
    )


def test_ms69b_publish_on_eviction():
    """MS-69B: evict_idle() must publish an RSS event per evicted model."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/model_registry_embed.cpp").read_text()
    assert "MLX model evicted:" in src, (
        "evict_idle must publish 'MLX model evicted:' RSS event for each stale key"
    )
    assert "reason=idle" in src, (
        "eviction RSS event must include reason=idle"
    )


# ---------------------------------------------------------------------------
# MS-70 — TES + history entry _meta persistence
# ---------------------------------------------------------------------------

def test_ms70_dispatch_history_persists_meta():
    """MS-70: dispatch_write_history must save envelope['meta'] as entry['_meta'].

    The entry is built by coordinator_run_record.h (shared with the streaming
    path); test_run_record.cpp asserts the behaviour (meta set -> "_meta" in the
    history entry). This checks the dispatch side still hands meta over."""
    import pathlib
    src_dir = pathlib.Path(__file__).resolve().parents[2] / "cpp_core/src"
    dispatch = (src_dir / "coordinator_routes_dispatch_history.h").read_text()
    record = (src_dir / "coordinator_run_record.h").read_text()
    assert 'r.meta = envelope["meta"]' in dispatch, (
        "dispatch_write_history must pass envelope['meta'] to the run record "
        "so TES and token_budget survive history reload"
    )
    assert 'entry["_meta"]' in record, "run_history_entry must write _meta"


def test_ms70_tes_stamped_in_dispatch_meta():
    """MS-70: dispatch_meta wires tes::compute into meta.tes.

    Structural-only wiring check — the TES *math* itself has a behavioral guard
    in tests/cpp/test_tes_compute.cpp (compute()/compute_rich() weighting, edge
    cases, RAG enrichment), built + run in CI. This just confirms the call site
    is still present."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_dispatch_meta.h").read_text()
    assert 'tes::compute' in src, "dispatch_meta must call tes::compute()"
    assert '"tes"' in src, "dispatch_meta must write meta['tes']"


# ---------------------------------------------------------------------------
# MS-72 — Streaming token accounting + TES onTes callback
# ---------------------------------------------------------------------------

def test_ms72_stream_llama_captures_last_data():
    """MS-72: stream_llama must capture last_data for timings/usage parsing."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/agent_stream_llama.h").read_text()
    assert "last_data" in src, (
        "stream_llama must capture last non-DONE data: payload in last_data"
    )
    assert "tokens_evaluated" in src, (
        "stream_llama must extract tokens_evaluated from timings"
    )
    assert "tokens_predicted" in src, (
        "stream_llama must extract tokens_predicted from timings"
    )


def test_ms72_stream_mlx_captures_usage():
    """MS-72: stream_mlx must parse usage.prompt_tokens/completion_tokens."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/agent_stream_llama.h").read_text()
    assert "prompt_tokens" in src, (
        "stream_mlx must parse usage.prompt_tokens from final SSE chunk"
    )
    assert "completion_tokens" in src, (
        "stream_mlx must parse usage.completion_tokens from final SSE chunk"
    )


# ---------------------------------------------------------------------------
# MS-72 — Streaming token accounting + TES propagation
# ---------------------------------------------------------------------------

def test_ms72_stream_llama_records_tokens():
    """MS-72: agent_stream_llama.h must call token_ledger::add after streaming.

    Wiring check only (that stream_llama records tokens). The ledger's accounting
    and overrun gate have a behavioral guard in tests/cpp/test_token_ledger.cpp."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/agent_stream_llama.h").read_text()
    assert "token_ledger::add" in src, (
        "agent_stream_llama.h must call token_ledger::add after stream completes"
    )
    assert "tokens_evaluated" in src or "tokens_predicted" in src, (
        "agent_stream_llama.h must parse llama-server timings for real token counts"
    )


# ---------------------------------------------------------------------------
# MS-73 — Token Budget Dashboard + overrun hard-stop
# ---------------------------------------------------------------------------

def test_ms73_reject_on_overrun_in_context():
    """MS-73: CoordinatorState must have reject_on_overrun field."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_context.h").read_text()
    assert "reject_on_overrun" in src, (
        "coordinator_context.h must declare reject_on_overrun in CoordinatorState"
    )


def test_ms73_dispatch_enforces_overrun():
    """MS-73: dispatch route must return 429 when reject_on_overrun and ledger overrun."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_dispatch.cpp").read_text()
    assert "reject_on_overrun" in src, "dispatch must check reject_on_overrun"
    assert "token_budget_exceeded" in src, "dispatch must return token_budget_exceeded error"


def test_ms73_metrics_json_route_exists():
    """MS-73: GET /api/metrics-json must exist for TokenBudgetDashboard polling."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_metrics.h").read_text()
    assert "/api/metrics-json" in src, (
        "coordinator_routes_metrics.h must register GET /api/metrics-json"
    )


# ---------------------------------------------------------------------------
# MS-75 — RAG Re-Ranking + Relevance Score UI
# ---------------------------------------------------------------------------

def test_ms75_rag_rerank_header_exists():
    """MS-75: rag_rerank.h must declare term_overlap and rerank functions."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/rag_rerank.h").read_text()
    assert "term_overlap" in src, "rag_rerank.h must declare term_overlap()"
    assert "rerank" in src, "rag_rerank.h must declare rerank()"
    assert "ScoredHit" in src or "relevance" in src, (
        "rag_rerank.h must define a scored hit type with relevance field"
    )


def test_ms75_dispatch_prepare_calls_rerank():
    """MS-75: dispatch_prepare must call rag_rerank::rerank when rag_rerank=true."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_dispatch_prepare.cpp").read_text()
    assert "rag_rerank" in src, "dispatch_prepare must check rag_rerank flag"
    assert "rag_rerank::rerank" in src, "dispatch_prepare must call rag_rerank::rerank()"


# ---------------------------------------------------------------------------
# MS-76 — History Search + Response Cache Observability
# ---------------------------------------------------------------------------

def test_ms76_cache_metrics_in_prometheus():
    """MS-76: GET /api/metrics must include response cache counters."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_metrics.h").read_text()
    assert "matrix_cache_hits_total" in src
    assert "matrix_cache_misses_total" in src
    assert "matrix_cache_size" in src
    assert "matrix_cache_evictions_total" in src


def test_ms76_history_search_endpoint():
    """MS-76: coordinator_routes_history_search.h must implement GET /api/history/search."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_history_search.h").read_text()
    assert "/api/history/search" in src
    assert "history_mutex" in src or "st.history" in src


# ---------------------------------------------------------------------------
# MS-77 — Speculative Decoding Observability + Quality Pass Agent Selector
# ---------------------------------------------------------------------------

def test_ms77_draft_acceptance_prometheus():
    """MS-77: GET /api/metrics must include matrix_agent_draft_acceptance gauge."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_metrics.h").read_text()
    assert "matrix_agent_draft_acceptance" in src
    assert "matrix_agent_kv_fill" in src


# ---------------------------------------------------------------------------
# MS-78 — Mode Preset Import / Export
# ---------------------------------------------------------------------------

def test_ms78_preset_export_endpoint():
    """MS-78: coordinator_routes_presets_url.h must implement GET /api/presets/:name/export."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_presets_url.h").read_text()
    assert "/export" in src
    assert "Content-Disposition" in src
    assert "attachment" in src


# ---------------------------------------------------------------------------
# MS-79 — Conversation Branching (Fork from History Entry)
# ---------------------------------------------------------------------------

def test_ms79_fork_endpoint_exists():
    """MS-79: coordinator_routes_history_fork.h must implement POST /api/history/:run_id/fork."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_history_fork.h").read_text()
    assert "/fork" in src
    assert "fork_session_id" in src
    assert "session_new_id" in src


# ---------------------------------------------------------------------------
# MS-80 — Response Diff (A/B Comparison)
# ---------------------------------------------------------------------------

def test_ms80_diff_endpoint_exists():
    """MS-80: coordinator_routes_history_diff.h must implement POST /api/history/diff."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_history_diff.h").read_text()
    assert "/api/history/diff" in src
    assert "run_id_a" in src and "run_id_b" in src


# ---------------------------------------------------------------------------
# MS-81 — Session Export (Markdown / JSON download)
# ---------------------------------------------------------------------------

def test_ms81_session_export_md_endpoint():
    """MS-81: coordinator_routes_session_export.h must implement export.md and export.json."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_session_export.h").read_text()
    assert "export.md" in src
    assert "export.json" in src
    assert "Content-Disposition" in src


# ---------------------------------------------------------------------------
# MS-82 — Prompt Templates with Variable Substitution
# ---------------------------------------------------------------------------

def test_ms82_template_routes_exist():
    """MS-82: coordinator_routes_templates.h must implement CRUD + render."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_templates.h").read_text()
    assert "/api/templates" in src
    assert "/render" in src
    assert "substitute" in src


# MS-171 Phase B — proactive memory-pressure eviction
# ---------------------------------------------------------------------------

def _read_ms171b(rel):
    import pathlib
    return (pathlib.Path(__file__).resolve().parents[2] / rel).read_text()


def test_ms171b_config_has_evict_at_pct():
    """MS-171B: guard Config + loader carry evict_at_pct."""
    src = _read_ms171b("cpp_core/src/mlx_memory_guard.h")
    assert "evict_at_pct" in src
    assert 'b.value("evict_at_pct", 0)' in src


def test_ms171b_pressure_exceeds_helper():
    """MS-171B: pressure_exceeds gates on enabled + range + pressure.

    The decision logic now has a BEHAVIORAL guard — tests/cpp/test_mlx_mem_guard.cpp
    exercises pressure_exceeds_at() (disabled / out-of-range / bad-telemetry / at &
    below threshold), built + run in CI. This keeps only a thin structural check
    that pressure_exceeds() still delegates to that unit-tested predicate, rather
    than asserting the function body text (which stayed green even when broken)."""
    src = _read_ms171b("cpp_core/src/mlx_memory_guard.h")
    assert "pressure_exceeds_at(" in src, "pure predicate must exist (unit-tested)"
    assert "inline bool pressure_exceeds(const Config& cfg)" in src
    assert "return pressure_exceeds_at(cfg" in src, (
        "pressure_exceeds() must delegate its decision to pressure_exceeds_at()"
    )


def test_ms171b_routes_evict_before_reject():
    """MS-171B: submit + stream evict idle models under pressure before rejecting."""
    src = _read_ms171b("cpp_core/src/coordinator_routes_mlx.cpp")
    assert src.count("mlx_mem_guard::pressure_exceeds(st.mlx_memory_guard_config)") == 2
    assert src.count("model_mem::ModelRegistry::instance().evict_idle(60)") == 2
    # eviction is INPROC-gated (evict_idle only exists under MATRIX_MLX_EMBED)
    assert "#ifdef MATRIX_MLX_INPROC" in src


# ---------------------------------------------------------------------------
# MS-171 Phase A — unified-memory guard + pressure telemetry
# (contract tests; restored — dropped from main during concurrent rebasing)
# ---------------------------------------------------------------------------

def _read_ms171a(rel):
    import pathlib
    return (pathlib.Path(__file__).resolve().parents[2] / rel).read_text()


def test_ms171_guard_header_exists():
    """MS-171: mlx_memory_guard.h defines Config, check(), pressure section."""
    src = _read_ms171a("cpp_core/src/mlx_memory_guard.h")
    assert "namespace mlx_mem_guard" in src
    assert "struct Config" in src
    assert "min_free_gb" in src
    assert "inline json check(" in src
    assert "pressure_memory_section" in src
    assert 'snap.value("ok", false)' in src


def test_ms171_guard_wired_into_state():
    """MS-171: CoordinatorState owns the guard config."""
    src = _read_ms171a("cpp_core/src/coordinator_context.h")
    assert '#include "mlx_memory_guard.h"' in src
    assert "mlx_memory_guard_config" in src


def test_ms171_guard_loaded_at_startup():
    """MS-171: coordinator_setup reads coordinator.mlx_memory_guard."""
    src = _read_ms171a("cpp_core/src/coordinator_setup.cpp")
    assert "mlx_mem_guard::load(coord)" in src
    assert "state.mlx_memory_guard_config" in src


def test_ms171_guard_rejects_on_stream_and_submit():
    """MS-171: both /api/mlx/submit and /api/mlx/stream pre-flight the guard."""
    src = _read_ms171a("cpp_core/src/coordinator_routes_mlx.cpp")
    assert '#include "mlx_memory_guard.h"' in src
    assert src.count("mlx_mem_guard::check(st.mlx_memory_guard_config)") == 2
    assert src.count('err(res, 503, mc.value("error"') == 2


def test_ms171_pressure_surfaces_unified_memory():
    """MS-171: /api/mlx/pressure includes unified_memory when available."""
    src = _read_ms171a("cpp_core/src/coordinator_routes_mlx.cpp")
    assert "mlx_mem_guard::pressure_memory_section()" in src
    assert 'out["unified_memory"]' in src


def test_ms171b_err_accepts_std_string():
    """MS-171B: err() takes const std::string& so guard can pass json string
    values (regression: NATIVE_COORD build was never compiled, hid a const
    char* mismatch that broke the in-process build)."""
    src = _read_ms171b("cpp_core/src/coordinator_routes_mlx.cpp")
    assert "void err(httplib::Response& res, int status, const std::string& msg)" in src


# ---------------------------------------------------------------------------
# MS-83 — Response Annotation (Thumbs Up/Down + Comment)
# ---------------------------------------------------------------------------

def test_ms83_annotations_endpoint():
    """MS-83: coordinator_routes_annotations.h must implement POST/GET /api/annotations."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_annotations.h").read_text()
    assert "/api/annotations" in src
    assert "rating" in src
    assert "run_id" in src


# ---------------------------------------------------------------------------
# MS-84 — Agent Contracts + Hierarchical Budget + RAG Trajectory Hooks
# ---------------------------------------------------------------------------

def test_ms84_budget_hierarchy():
    """MS-84: token_budget_hierarchy.h defines BudgetHierarchy + resolve().

    Structural check only — the agent>mode>global resolution and the JSON loader
    have a behavioral guard in tests/cpp/test_token_budget_hierarchy.cpp (built +
    run in CI)."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/token_budget_hierarchy.h").read_text()
    assert "BudgetHierarchy" in src
    assert "resolve" in src
    assert "load_hierarchy" in src or "load_budget_hierarchy" in src


def test_ms84_agent_contract():
    """MS-84: agent_contract.h must define AgentContract and ContractLedger."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/agent_contract.h").read_text()
    assert "AgentContract" in src
    assert "ContractLedger" in src
    assert "overrun" in src


def test_ms84_rag_trajectory():
    """MS-84: rag_trajectory.h must define Entry and record hooks."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/rag_trajectory.h").read_text()
    assert "rag_trajectory" in src
    assert "Entry" in src or "session_id" in src


def test_ms84_context_has_hierarchy_and_contracts():
    """MS-84: CoordinatorState must hold BudgetHierarchy and ContractLedger."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_context.h").read_text()
    assert "BudgetHierarchy" in src or "token_budget_hierarchy" in src
    assert "ContractLedger" in src or "contract_ledger" in src


# ---------------------------------------------------------------------------
# MS-85 — Adaptive Controls + Symbolic Importance + RAG Enrichment
# ---------------------------------------------------------------------------

def test_ms85_symbolic_importance():
    """MS-85: symbolic_importance.h must define score() and rank()."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/symbolic_importance.h").read_text()
    assert "symbolic_importance" in src
    assert "score" in src
    assert "rank" in src


def test_ms85_adaptive_select():
    """MS-85: adaptive_select.h must define Factors and compute()."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/adaptive_select.h").read_text()
    assert "adaptive_select" in src
    assert "Factors" in src
    assert "compute" in src


# ---------------------------------------------------------------------------
# MS-86 — KV Importance Eviction + Progressive Compaction
# ---------------------------------------------------------------------------

def test_ms86_kv_importance_indexer():
    """MS-86: kv_importance_indexer.h must define SlotScore and score_port."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/kv_importance_indexer.h").read_text()
    assert "kv_importance" in src
    assert "SlotScore" in src
    assert "score_port" in src


def test_ms86_context_gate_fidelity():
    """MS-86: context_gate.h must emit importance_original and fidelity_ratio."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/context_gate.h").read_text()
    assert "fidelity_ratio" in src
    assert "importance_original" in src


def test_ms86_kv_auto_clear_uses_importance():
    """MS-86: kv_auto_clear.h must use kv_importance_indexer for selective eviction."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/kv_auto_clear.h").read_text()
    assert "kv_importance" in src
    assert "score_port" in src or "SlotScore" in src


# ---------------------------------------------------------------------------
# MS-87 — Enhanced TES + RL Trajectory Logger + Impact Dashboard
# ---------------------------------------------------------------------------

def test_ms87_rl_trajectory_logger():
    """MS-87: rl_trajectory_logger.h must define RlTrajectory, record, export_jsonl."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/rl_trajectory_logger.h").read_text()
    assert "RlTrajectory" in src or "Trajectory" in src
    assert "export_jsonl" in src
    assert "rolling_stats" in src


def test_ms87_tes_rich_compute():
    """MS-87: tes.h must define TesFactors and compute_rich()."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/tes.h").read_text()
    assert "TesFactors" in src
    assert "compute_rich" in src
    assert "fidelity_ratio" in src


# ---------------------------------------------------------------------------
# MS-88 — Swarm Supervisor + Contract-Driven Policy Engine
# ---------------------------------------------------------------------------

def test_ms88_swarm_supervisor_header():
    """MS-88: swarm_supervisor.h must define PolicyDecision, SupervisorResult, analyse."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/swarm_supervisor.h").read_text()
    assert "PolicyDecision" in src
    assert "SupervisorResult" in src
    assert "analyse" in src
    assert "apply" in src


def test_ms88_supervisor_in_context():
    """MS-88: CoordinatorState must hold supervisor_enabled and supervisor_audit."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_context.h").read_text()
    assert "supervisor_enabled" in src
    assert "supervisor_audit" in src


def test_ms88_supervisor_audit_route():
    """MS-88: coordinator_routes_supervisor.h must serve GET /api/supervisor/audit."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_supervisor.h").read_text()
    assert "/api/supervisor/audit" in src


# ---------------------------------------------------------------------------
# MS-89 — Hardware Optimizations + Predictive UX + Export Polish
# ---------------------------------------------------------------------------

def test_ms89_prefix_cache():
    """MS-89: prefix_cache.h must define Entry, record, and ranked."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/prefix_cache.h").read_text()
    assert "prefix_cache" in src
    assert "record" in src
    assert "ranked" in src


def test_ms89_dispatch_simulation():
    """MS-89: dispatch_simulation.h must define SimResult and simulate()."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/dispatch_simulation.h").read_text()
    assert "SimResult" in src
    assert "simulate" in src
    assert "estimated_tokens" in src or "would_overrun" in src


def test_ms89_simulate_route():
    """MS-89: coordinator_routes_simulate.h must register POST /api/simulate."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/coordinator_routes_simulate.h").read_text()
    assert "/api/simulate" in src


# ---------------------------------------------------------------------------
# MS-90 — Trajectory Quality Scoring for Distillation Export
# ---------------------------------------------------------------------------

def test_ms90_trajectory_quality_header():
    """MS-90: trajectory_quality.h must define QualityFactors and compute()."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/trajectory_quality.h").read_text()
    assert "trajectory_quality" in src
    assert "QualityFactors" in src
    assert "compute" in src
    assert "from_json" in src


# ---------------------------------------------------------------------------
# MS-91 — Entropy-Guided KV Eviction + Multi-Swarm Contract Negotiation
# ---------------------------------------------------------------------------

def test_ms91_kv_layer_entropy():
    """MS-91: kv_layer_entropy.h defines LayerProfile + rank_for_eviction.

    Structural check only — the ranking contract (descending eviction_priority,
    empty-context → 1.0, [0,1] clamp, port identity) has a behavioral guard in
    tests/cpp/test_kv_layer_entropy.cpp (built + run in CI)."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[2]
           / "cpp_core/src/kv_layer_entropy.h").read_text()
    assert "kv_layer" in src
    assert "LayerProfile" in src
    assert "eviction_priority" in src
    assert "rank_for_eviction" in src


