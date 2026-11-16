# Matrix Swarm Distillation Trajectory Schema

## Where it lives
Each run's `RlTrajectory` is kept in coordinator memory (the last 2000 runs) and is not
exported. The dispatcher reads the session's recent records to adjust the next run.

## Delivery
When `coordinator.distillation.push_url` is set, each run whose `quality_score` is at or above
`quality_threshold` (default 0.6) is announced to `<push_url>/api/webhook/trajectory` as
`{"event":"trajectory_quality","session_id","run_id","quality_score"}`. Unscored runs (`-1`) are
never sent. A non-2xx or unreachable target is logged.

## Fields

| Field | Type | Description |
|---|---|---|
| `session_id` | string | Coordinator session identifier |
| `run_id` | string | Unique run identifier (correlates with history) |
| `mode` | string | Active swarm mode: `flat`, `cascade`, `pipeline`, `router` |
| `prompt` | string | User prompt text |
| `timestamp_ms` | int | Unix epoch milliseconds |
| `tokens_consumed` | int | Total tokens used in this run |
| `budget` | int | Session token budget (0 = unlimited) |
| `tes` | float | Token Efficiency Score 0–1 (density+fidelity+importance+RAG) |
| `gate_triggered` | bool | Whether the summarization gate compressed the prompt |
| `fidelity_ratio` | float | Compression fidelity 0–1 (1.0 = no compression) |
| `kv_auto_cleared` | bool | Whether KV cache was auto-cleared this run |
| `kv_pressure_before` | float | KV fill ratio 0–1 at dispatch start |
| `kv_pressure_after` | float | KV fill ratio 0–1 after dispatch |
| `rag_hit_rate` | float | RAG hits / top_k (0 if RAG not used) |
| `rag_hits` | array | Retrieved chunks: `[{source_path, chunk_idx, distance, relevance?, content}]` |
| `contracts` | array | Per-agent contract state: `[{agent, allocation, used, overrun, delegations_used}]` |
| `any_overrun` | bool | Whether any agent exceeded its token allocation |
| `quality_score` | float | Computed quality 0–1 (TES×0.35 + fidelity×0.20 + importance×0.20 + RAG×0.10 − overrun) |
| `importance_scores` | object | Per-agent symbolic importance: `{ agent_name: float }` |
| `agent_outputs` | object | Per-agent response text: `{ agent_name: string }` |
| `supervisor_decisions` | array | Supervisor policy: `[{agent, action, reason, confidence}]` (omitted when supervisor disabled) |

## quality_score formula
```
quality = tes * 0.35
        + fidelity_ratio * 0.20
        + avg(importance_scores.values()) * 0.20
        + rag_hit_rate * 0.10
        - overrun_penalty         # -0.10 if any_overrun
```
Returns `-1` when insufficient data (no tokens consumed).

## Example record
```json
{"session_id":"sess-abc123","run_id":"run-xyz","mode":"cascade",
 "prompt":"Explain gradient descent","timestamp_ms":1748823600000,
 "tokens_consumed":1842,"budget":5000,"tes":0.71,
 "gate_triggered":false,"fidelity_ratio":1.0,
 "kv_auto_cleared":false,"kv_pressure_before":0.45,"kv_pressure_after":0.48,
 "rag_hit_rate":0.8,"rag_hits":[{"source_path":"ml_notes.txt","distance":0.12}],
 "contracts":[{"agent":"coder","allocation":2000,"used":921,"overrun":false}],
 "any_overrun":false,
 "quality_score":0.84,
 "importance_scores":{"coder":0.72,"reviewer":0.61},
 "agent_outputs":{"coder":"Gradient descent is...","reviewer":"Good explanation..."}}
```
