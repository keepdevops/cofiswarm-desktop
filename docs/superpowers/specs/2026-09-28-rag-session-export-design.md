# RAG session export: swarm plans as OpenHands input

**Date:** 2026-09-28 · **Status:** design approved in chat, spec awaiting review

## Goal

Plan a feature in the swarm (architect, security, reviewer, …), then have
OpenHands build it with those notes as its spec. OpenHands never talks to the
swarm: it reads a Markdown file that you export from the RAG store, review, and
edit, then drop into the repository OpenHands works on.

## Decisions (from brainstorming)

| Question | Decision | Why |
|---|---|---|
| Purpose | Plan in swarm, build in OpenHands | The concrete workflow; general recall and QA use were rejected |
| Scoping | You name the session | Precise; other projects' and test sessions never leak in |
| Approach | Export to a file | Read-only by construction; whole session, not top-k; reviewable; works with the swarm down |

Rejected: a read-only MCP bridge (new service, and unreviewed 8B output goes
straight into the agent); a microagent calling the sidecar with `curl` (top-k
only, and the same unauthenticated port also serves delete/ingest). The MCP
bridge can be added later on top of the same read module.

## Facts this design relies on

Verified in code during brainstorming:

- Each agent's answer is stored as source `agent://<session_id>/<agent_id>`
  (`rag/service.py` `handle_ingest_agent`). A re-run does **not** fully
  overwrite the source: the upsert (`rag/store.py`, ON CONFLICT (source_path,
  chunk_idx)) replaces the chunks the new answer produces but keeps any older,
  higher `chunk_idx` rows, so a shorter re-run leaves a stale tail. Every chunk's
  metadata carries `content_hash`, the sha256 of the whole answer it came from,
  and chunk 0 is rewritten on every ingest, so the exporter keeps only chunks
  whose hash matches chunk 0's (logging how many stale chunks it dropped). The
  store thus yields each agent's **latest** answer, not the conversation. Your
  prompts are not stored.
- A response byte-identical to one already stored under another source is
  **skipped entirely** (`_embed_and_upsert` content-hash dedup), so that agent
  can be missing from a session.
- `agent://` sources use the window chunker: 60-line windows, 8-line overlap,
  with `line_start`/`line_end` in each chunk's `metadata`, plus `chunk_idx`
  (`rag/chunker.py`). The original text can be rebuilt exactly.
- Source listing supports substring matching (`ILIKE`); search filters by exact
  `source_path` (`rag/store.py`).
- Session IDs are `sess_<epoch_ms>_<hex>` (`cpp_core/src/session_store.cpp`),
  e.g. `sess_1790621074694_1`. The UI's Prompt History shows only the first 8
  characters (`sess_179`), which are **not** unique: every session in a ~115-day
  window shares them. The export's candidate listings therefore show the update
  time to the second and each session's agents, capped at 10.
- OpenHands on Qwen2.5-14B usually runs with the swarm down (memory), while
  pgvector stays up, so the store, not the coordinator, is the source.

## Section 1: command and output

```bash
./ccc_scripts/brewctl rag export <session> [-o PATH] [--agents a,b,...] [--force]
```

- `<session>`: full session ID or a unique prefix (find IDs with
  `brewctl rag sources`).
- Without `-o`: Markdown to stdout. With `-o`: write the file; refuse to
  overwrite an existing file unless `--force`, so edited notes aren't clobbered.
- `--agents`: only these agents, in the order given.
- Needs only pgvector: no embedder, no swarm, no sidecar. Never writes to the store.

File format:

```markdown
# Swarm session <full session id>

> Exported from cofiswarm RAG on <YYYY-MM-DD HH:MM>. Unverified output from
> local models: review and edit before using as a spec.
> Contains each agent's latest response in this session; your prompts are not stored.

## architect
_updated <YYYY-MM-DD HH:MM> · agent://<session>/architect_

<full text, reassembled>

## security
…
```

Agents are ordered oldest update first (roughly the order planning happened),
unless `--agents` sets the order.

## Section 2: components and data flow

- **New `ccc_inf/orchestration/rag/session_export.py`** (target ≤ 200 lines).
  `store.py` is already 319 lines, so it is not extended. The module opens its
  own asyncpg pool using the same DSN resolution as `PgVectorStore`
  (`RAG_DSN` / `DEFAULT_DSN`), read-only queries only.
  1. `resolve_session(prefix) -> session_id`: list sources matching
     `agent://<prefix>`, group by session ID.
  2. `fetch_agents(session_id, agents?) -> list[AgentNotes]`: all chunks for
     `agent://<session_id>/%` ordered by `source_path, chunk_idx`, plus each
     source's latest `created_at`.
  3. `reassemble(chunks) -> text`: stitch using `line_start`/`line_end`,
     skipping lines already emitted. Pure function.
  4. `render_markdown(session_id, agents, exported_at) -> str`. Pure function.
- **`ccc_scripts/brewctl.py`**: an `export` subparser under `rag` plus a
  dispatch branch calling the module (275 → about 290 lines). File writing and
  the `--force` guard live in the module, not in `brewctl.py`.

## Section 3: errors and edge cases

Every failure logs via `logger.error` and exits nonzero with a readable message.

| Case | Behaviour |
|---|---|
| No session matches | Error, listing the most recent sessions (up to 10, then "… and N more") with update time to the second and agents |
| Prefix matches several | Error, listing the candidates the same way |
| `-o` exists, no `--force` | Error naming the file; nothing written |
| `-o` is a directory | Error asking for a file path, even with `--force` |
| `-o` cannot be checked (e.g. permission denied) | Error naming the path; no pgvector hint |
| pgvector unreachable | Error pointing at `brewctl rag health` |
| `--agents` names an absent agent | Error listing the agents that exist in that session |
| Chunk line ranges leave a gap | Text is still exported with a visible `[… lines N–M missing from store …]` marker, and a warning is logged |
| Agent not present (dedup skip) | The header lists the agents found; the note in `docs/rag-history-only.md` explains why one can be missing |

Inputs (`<session>`, `--agents`) are validated with a pydantic model at the
CLI boundary: session prefix and agent names must match `[A-Za-z0-9._-]`, the
set ingest keeps (`SAFE_SEG_RE` in `rag/service.py`; anything else was rewritten
to `_` when stored). The prefix needs at least 4 characters.

## Section 4: testing

Unit tests in `ccc_code/cpp/yyyyy/tests/test_rag_session_export.py`, following
`test_brewctl_rag.py`: database mocked, no pgvector needed.

- `reassemble`: overlapping windows rebuild the exact original; a single chunk;
  an injected gap produces the marker; out-of-order input is sorted by `chunk_idx`.
- `resolve_session`: exact ID, unique prefix, ambiguous prefix, no match.
- `render_markdown`: header text, agent order (oldest first, and `--agents`
  order), `updated` and source lines.
- CLI/file: stdout default; `-o` writes; existing file without `--force` is
  refused and left untouched; with `--force` it is replaced; invalid inputs
  are rejected by validation.

## Out of scope

- Exporting prompts or earlier runs (not in the store; would need the
  coordinator's `sessions.json`).
- An MCP bridge or any network-facing read API.
- Backfilling old sessions (`rag-backfill-sessions.py` exists; running it is a
  separate decision).
- UI changes (e.g. a copy-session-ID button).

## Documentation

- `brewctl rag export` added to the `matrix-rag` skill's command list and to
  the RAG section of `CLAUDE.md`.
- A "Plan in swarm, build in OpenHands" section in `docs/rag-history-only.md`:
  export → review → point OpenHands at the file, and the three limits in the
  header (latest answer per agent, no prompts, dedup can drop an agent).
