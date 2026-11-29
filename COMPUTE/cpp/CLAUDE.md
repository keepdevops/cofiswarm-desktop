# C++ proxy and coordinator

## Memory budget

llama-server memory is sized from the machine at `/api/configure` (`proxy_memory_budget*`, `gguf_kv_shape`).
Each decision is logged as one `[Budget]` line per group in `logs/proxy.log`.

- **KV size:** bytes per token come from each GGUF's header (layers × KV heads × K+V length × cache-type bytes).
- **Pools:** `ram` is total × 0.78 (the UI's warn ratio). `vram` holds groups on the GPU. On Linux/NVIDIA it is
  the card's total − 1 GiB. vLLM's `gpu_mem_util` slice is reserved out of it.
- **Mac GPU pool:** on Apple Silicon, `vram` is the GPU memory limit macOS enforces (`gpu_memory_limit.cpp`):
  `MATRIX_GPU_LIMIT_MB`, else `iogpu.wired_limit_mb` when set, else Metal's `recommendedMaxWorkingSetSize`
  (loaded with `dlopen`, so the proxy links no frameworks). It is about ⅔ of RAM on small Macs and 28.1 of
  36 GB on the M3 Max. It is a cap on host RAM, so its weights, KV and MLX weights also come out of the RAM
  left for prompt caches (`Pool::shares_host_ram`). `/api/memory` reports it as `gpu_limit_gb` /
  `gpu_limit_source`, and the UI's memory panel budgets against it. Never branch on the chip name.
- **One pool rule (`gpu_budget.h`):** `vram_pool_from()` builds the `vram` pool on every OS, and
  `proxy --print-gpu-budget` prints it as JSON for `cofiswarm-desktop models`, which checks a roster
  fits before downloading. On Linux `MATRIX_GPU_LIMIT_MB` replaces the card's total (no 1 GiB
  margin), as on the Mac. vLLM's reservation is a share of the pool's total.
- **Fit check (Mac):** when the weights alone exceed the Mac's GPU limit, `/api/configure` answers 422 with
  `[Configure] REJECTED: GPU memory: …` before anything is spawned or killed. If the limit can't be read, the
  Mac falls back to `ram` at 0.78 and nothing is refused. Linux is not refused here.
- **Context:** the roster's `-c` is shrunk, never grown, by one shared factor when KV would not fit (floor
  512/slot, step 256).
- **Prompt cache:** RAM left after weights and KV becomes each server's `--cache-ram`, capped at 8192 MiB.
  That is llama.cpp's default, which when unset let four servers claim 32 GB on a 36 GB Mac. An explicit
  `--cache-ram` in `extra_args` is kept and counted.
- **Use total memory, not free memory.** Plans must be deterministic. The diff re-plans the running roster the
  same way, or every budgeted field would look changed and an identical reconfigure would respawn everything.
- **Fallback:** anything unreadable leaves that group as the roster asks. `MATRIX_MEMORY_BUDGET=off` disables
  the budget.

## Configure plan (dry run)

- `POST /api/configure/plan` (`proxy_configure_plan.cpp`) runs `/api/configure`'s checks, port grouping with
  live-port affinity, memory budget and diff, then stops: no in-flight gate, no spawn, kill or write, no
  `[Budget]` lines. It answers `servers` (real port, backend, agents, budgeted context, `action: keep|start`)
  and `stop`, or the same 400 / 422 a launch would.
- The UI has no port logic of its own. `runDeploy` plans the exact agents it is about to launch and polls and
  fetches logs for those ports. Do not bring back a UI-side port guess (`computeLayout` numbered from 8080
  while the live engines ran on 8084+), and do not regenerate `DYNAMIC_PORT_BASE` into the UI.

## Engine ports

- Engines take ports from `dynamicPorts` in `stack-defaults.json` (8080–8099), skipping every named stack
  port (`stack_ports::named_ports()`, env overrides applied). `RAG_EMBED_PORT` (8090) is one: it sits inside
  the range, and an engine handed it while the embedder was down made `brewctl up` reuse a chat model as
  the embedder. Logic: `engine_port_pick.h`.
- A used-up range answers 422 (`No free engine port in 8080-8099 …`); pinning a named stack port answers
  400. Both apply to `/api/configure` and the dry-run plan, before anything spawns. Pins outside the range
  (the vLLM profile's 8100) are fine.
- The embedding server is spawned by `brewctl up`, not the proxy, and carries `--slot-save-path
  <slots>/embed` (`ownedEmbed`). `proxy_reap.h`'s patterns never match it, so the UI's Shutdown leaves RAG up.

## CPU pin

- A `--device none` in an agent's `extra_args` pins it to CPU, and `extra_args` merges per server group.
  `foreman` and `reasoner` carry one in the stock roster, because the full roster does not fit a small discrete
  GPU. Co-group a pinned agent with unpinned ones and the whole group lands on CPU at ~5 tok/s, with
  `--n-gpu-layers 99` still on the command line.
- On Apple Silicon the budget lifts the pin (`proxy_cpu_pin.h`), because unified memory means `--device none`
  frees nothing and only runs slower. It removes the flag, sets `gpu_layers` to 99 and logs
  `[Budget] … --device none lifted`. Measured on the M3 36 GB, same request: reasoner (R1-14B) 12.1 → 31.5
  tok/s, foreman (1B) 147 → ~380; unpinned groups did not slow.
- Linux keeps the pin, where it guards VRAM. `MATRIX_MEMORY_BUDGET=off` keeps it everywhere.

## Backend ids

Valid ids are `llama` · `mlx` · `vllm` (+ `docker`, `docker-vllm`), never `llamacpp`.

- `/api/configure` rejects an unknown or wrong-typed `backend`/`engine` (such as `"backend": 7`) with HTTP 400
  and a `[Configure] REJECTED:` line before anything spawns (`proxy_configure_ports_build.cpp`). Keep this
  check: spawn's final `else` is the llama branch, so an unknown id once started a llama server that looked
  correct but missed every `backend == "llama"` test (wrong health-probe branch, unclassified KV-pressure
  metrics, no 5 s stagger between llama servers). The UI shipped `llamacpp` on that path.
- The spawn fallthrough prints `[Configure] BUG:` if a non-llama backend ever reaches it.
- `normalizeBackend()` in `coordinatorData.jsx` maps legacy spellings on the UI side, so saved graphs migrate
  instead of returning 400.

## Lessons routes

The RAG sidecar owns the store (`GET /lessons`, `POST /lessons`, `POST /lessons/search`, `PUT /lessons/votes`,
`DELETE /lessons/{run_id}`); the coordinator fronts it, so the UI talks to one origin.
- `PUT /api/history/:run_id/outcome` `{verdict: up|down|null, source: user|test}` sets the vote; a test verdict
  never replaces or clears the user's (409). The run's lesson and the credit of the lessons it used follow off
  the request (`lesson_sync.h`).
- `POST /api/lessons/:run_id` writes the lesson of an eligible upvoted run, else 409 with the reason. The writer
  is `lessons.agent`, else the synthesizer, else the first agent that ran, else the first live answering agent,
  with a neutral system prompt (`lesson_prompt.h`).
- `GET /api/lessons?limit=&offset=` (limit ≥ 1, offset ≥ 0, else 400) and `DELETE /api/lessons/:run_id`
  (`{deleted: bool}`; the upvote stays) back the UI's Lessons list.
- One FIFO worker (`lesson_worker.h`) carries every sidecar write, so a delete never overtakes the write it
  cancels. A per-run epoch, bumped by clear, down, edit and delete, discards a write that started earlier.
  Never call the sidecar or an engine under `history_mutex` or `lessons.mu`.
- 504 means the store did not answer in time and the action **may still land**: "the lesson may still be
  saved" / "may still be deleted". 502 means the store answered with a failure. httplib reports a read timeout
  and a reset alike, so both are 504.
- On start the coordinator re-sends the votes of runs that have lessons (restart repair, 5 tries).

## Request temperature

- The stream and `/api/architect` bodies may name `temperature` (0–2 on the stream; the field
  omitted or null leaves each agent's own). That value is stamped onto the run's agent copies
  (`apply_request_temperature`) so llama, MLX and vLLM all sample at it. History still records
  the request's temperature (default 0.7 when omitted). The lesson writer is not a user run and
  keeps the writer's own temperature.

## One stream route

- `/api/architect/stream` runs MLX agents through the same pre-run guard as `/api/mlx/stream`
  (`mlx_prerun::guard`: idle-model eviction, then the unified-memory refusal). A refusal is HTTP 503.
- `POST /api/session/clear` clears the MLX session store. A string `session_id` clears that one
  (`{"cleared":[id]|[]}`); omitted or null clears all (`{"cleared_count":n}`); any other type is 400.
  The proxy forwards it with the other coordinator posts. `/api/mlx/stream` and `/api/mlx/session/clear`
  stay, and each logs its replacement once per process.

## Built-in modes never run as graphs

- `flat`/`pipeline`/`cascade`/`router` reject `edges`/`rounds` on `PUT /api/modes/<m>/agents` (HTTP 400;
  `edges:null` still clears). Edges left on one by an older `swarm-config.json` are ignored at dispatch with an
  `⚠️ ignoring N saved edges` line.
- A drawn topology runs as its own graph mode: a named `/api/graphs` preset, or the scratch `graph-<pattern>`
  the UI saves on Launch. `/api/modes` reports `kind: builtin|graph` and `base_mode`.
- Every wizard card except Swarm draws default edges, so those cards launch as `graph-<pattern>` (Router runs
  as a DAG, and its preset saves `route: "select"` so the hub classifies instead of answering: see below). Pick Swarm or clear the edges to run a built-in mode.

## Routed graphs (`route: "select"`)

- A graph preset may carry `route` (`"select"` | `"all"`), `router` (the routing node) and `max_select` (default 3).
  Absent `route` is `"all"`: every node runs, as before. The UI's Router pattern saves `select` with its hub node;
  its "Run all candidates" toggle saves `all`. `custom_modes::apply` mirrors the three keys into the mode's config.
- With `select`, the router node does not answer. `graph_route_run.cpp` asks its engine the built-in router's
  classifier prompt (`router_classifier::build_classifier_prompt`, its own system prompt ignored) over its forward
  successors only. Only the picked ones run, on the original prompt, plus whatever sits downstream; a node whose
  predecessors were all skipped is skipped. `skipped` in the route event is that full set, so the UI greys
  every node that will not run. Selection and skip logic is pure, in `graph_route.{h,cpp}`.
- **No valid pick is a visible fallback, never a silent one.** No SELECTED line, only unknown names, a blank reply or
  a failed call runs every successor. A `route` SSE event `{router, selected, skipped, fallback, reason?}` goes out
  before the candidates run, the same object is stored as the history entry's `_meta.route`, and the log has a line
  for a selection and a louder `FELL BACK` line for a fallback (the classifier's reply, clipped to 200 characters).
  A stop during the classifier is not a fallback: the run ends with `[graph] stopped during routing` and no route event.
- `PUT /api/graphs` refuses (400, naming the field) a bad `route`, a `select` with no `router` or a `router` that is
  not a node with an outgoing edge, a non-positive `max_select`, and `select` on a cyclic graph. If a cyclic graph
  still reaches the executor with `select`, it runs everything and says so in the `route` event.
