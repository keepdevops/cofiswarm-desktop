# CofiSwarm User Manual: Advanced

RAG, per-run metrics, resilience and the standalone config editor. Daily use is in the [User Manual](USER_MANUAL.md).

---

## 1. RAG (context injection)

When RAG is enabled and the pgvector container is running, the coordinator retrieves relevant chunks from the indexed codebase and prepends them to the prompt before dispatch.

### Indexing

```bash
# Start pgvector
bash ccc_scripts/rag-docker-compose.sh up

# Index a directory (one path per run; off without RAG_ALLOW_FILE_INGEST=1)
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./ccc_code/cpp/yyyyy/cpp_core --embedder hash
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./ccc_inf/orchestration --embedder hash

# Query the index
./ccc_scripts/brewctl rag query "kv router" -k 5 --embedder hash
```

Filesystem indexing is off by default, which keeps application source out of the vector store. `rag index` and
`brewctl up --index-path DIR` both need `RAG_ALLOW_FILE_INGEST=1`, and exit with an error without it. A plain
`brewctl up` indexes nothing. Override the DSN with `RAG_DSN=postgresql://...`.

### Enable in config

```json
"rag": { "enabled": true, "top_k": 3, "min_score": 1.0, "embedder": "hash" }
```

`min_score` is a cosine distance ceiling (0 = identical, 1 = orthogonal). Use `1.0` (no filter) for the `hash` embedder; `~0.6` for semantic embedders.

### Request-level toggle

```json
POST /api/architect { "prompt": "...", "use_rag": true, "rag_top_k": 5 }
```

### Per-agent targeting

Set `"use_rag": true` on individual agents in `swarm-config.json` to inject RAG context only for specific roles (e.g. inject codebase context for `programmer` but not `architect`).

### Managing the index

There is no RAG panel in the UI. Use `brewctl rag`: `sources` lists what is indexed, `health` checks pgvector, and `query` tests retrieval.

Hit metadata appears in `meta.rag` in the response envelope.

---

## 2. Per-run metrics

Every dispatch response carries:

```json
"meta": {
  "wall_ms": 4231.7,
  "timings": {
    "architect":  { "calls": 1, "total_ms": 1820, "completion_tokens": 412 },
    "programmer": { "calls": 1, "total_ms": 2104, "completion_tokens": 538 }
  }
}
```

No UI panel shows this yet. The streaming endpoint emits the same payload as a final `metrics` SSE event before `done`.

Cached responses show zero ms (the cache short-circuits before timing). Token counts in streaming mode are word-counts (~25–40% off from a true tokenizer count) — use them for relative comparison, not absolute budgeting.

---

## 3. Circuit breaker and resilience

### Circuit breaker

Each agent has its own failure tracker. After **3 failures within 60 s** the breaker opens and that agent is excluded from dispatch for a **30 s cooldown**. Then it goes half-open: the next call re-probes (success closes the breaker; failure re-opens it).

- They are listed in `meta.excluded_unhealthy[]` in the response envelope.
- Snapshot: `GET /api/health/agents`.

### Retry

One automatic retry (250 ms backoff) on transient HTTP failures: 5xx, empty 200 body, connect timeout, read timeout. 4xx errors never retry.

### Pipeline skip-with-warning

A failed pipeline stage is recorded in `meta.errors[]` and the chain continues from the last good output. The downstream stage never sees the error message.

### Cascade safety

Failed cascade agents are excluded from the synthesizer's input and recorded in `meta.errors[]`. The synthesizer always receives only successful outputs.

---

## 4. Swarm config editor (standalone)

A guardrailed editor for `swarm-config.json` outside the main UI:

```bash
bash ccc_scripts/open-swarmconfig-editor.sh
```

**Validation enforced before export:** strict JSON + schema checks, unique/safe agent names, duplicate backend+port collision detection, model/path guardrails (blocks `..`, shell metacharacters). Export is disabled until all blocking errors are resolved. Downloaded file is saved as `swarm-config.validated.json`.

**Editing features:** format/minify, copy all / copy validated, drag-and-drop JSON, find/replace, word wrap, font size, light/dark theme, session restore via `localStorage`, undo/redo, JSON merge (agents by name; coordinator/ui deep-merge), agent rename across all roster lists, browser-side presets, path check via File System Access API, agent sidebar jump links, collapsible schema cheat sheet.

**Keyboard shortcuts:**

| Shortcut | Action |
|---|---|
| **⌘/Ctrl+Enter** | Validate |
| **⌘/Ctrl+S** | Download when valid; re-validate otherwise |
| **⌘/Ctrl+G** | Go to line |
| **⌘/Ctrl+F** | Find |
| **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z** | Undo / redo |
