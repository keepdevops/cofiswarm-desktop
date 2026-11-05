# C++ proxy and coordinator

Split out of the root `CLAUDE.md`, which holds the rules that apply everywhere.

## Memory budget and CPU pin

**llama-server memory is sized from the machine at `/api/configure`** (`proxy_memory_budget*`,
`gguf_kv_shape`). KV bytes/token come from each GGUF's header (layers × KV heads × K+V
length × cache-type bytes). Pools: `ram` (total × 0.78, the UI's warn ratio; also Apple's
unified GPU) and, on Linux/NVIDIA, `vram` (total − 1 GiB) for GPU-offloaded groups; vLLM's
`gpu_mem_util` slice and MLX weights are reserved out of them. The roster's `-c` is
**shrunk, never grown**, by one shared factor when KV would not fit (floor 512/slot, step 256),
and the RAM left after weights and KV becomes each server's `--cache-ram` (cap 8192 MiB —
llama.cpp's default, which unset let four servers claim 32 GB of prompt cache on a 36 GB
Mac). One `[Budget]` line per group in `logs/proxy.log` says what it decided. Plans use
**total** memory, so they are deterministic; the diff re-plans the running roster the same
way, or every budgeted field would look changed and an identical reconfigure would respawn
everything. Anything unreadable leaves that group as the roster asks. `MATRIX_MEMORY_BUDGET=off`
disables it; an explicit `--cache-ram` in `extra_args` is kept and counted.

**A `--device none` in an agent's `extra_args` pins it to CPU, and `extra_args` merges
per SERVER GROUP.** `foreman` and `reasoner` carry one in the stock roster — a deliberate
workaround, since the full roster does not fit a small discrete GPU. But co-group a pinned agent with
unpinned ones and the whole group lands on CPU at ~5 tok/s while `--n-gpu-layers 99` is
still on the command line.

**On Apple Silicon the budget lifts that pin** (`proxy_cpu_pin.h`): with unified memory the
GPU and CPU share one pool, so `--device none` frees nothing and only runs slower. It is
removed and `gpu_layers` set to 99, with a `[Budget] … --device none lifted` line. Measured
on the M3 36 GB, same request: reasoner (R1-14B) 12.1 → 31.5 tok/s, foreman (1B) 147 → ~380;
the unpinned groups did not slow. Linux keeps the pin — there it guards VRAM.
`MATRIX_MEMORY_BUDGET=off` keeps it everywhere.

## Backend ids and built-in modes

- **Backend ids are `llama` · `mlx` · `vllm` (+ `docker`, `docker-vllm`) — never
  `llamacpp`.** `/api/configure` now **rejects an unknown or wrong-typed backend with
  HTTP 400** and a `[Configure] REJECTED:` line, before anything spawns
  (`proxy_configure_ports_build.cpp`). It did not always: spawn's final `else` is the
  llama branch, so an unrecognised id started a llama server and *looked* correct while
  every explicit `backend == "llama"` test missed it — wrong health-probe branch,
  unclassified KV-pressure metrics, no 5 s stagger between llama servers. The UI shipped
  `llamacpp` on exactly that silent path. A present-but-non-string `backend`/`engine`
  (`"backend": 7`) is likewise rejected rather than treated as absent, which used to make
  it fall through to the filename-extension default and spawn. The spawn fallthrough now
  prints `[Configure] BUG:` if a non-llama backend ever reaches it. `normalizeBackend()`
  in `coordinatorData.js` maps the legacy spellings on the UI side, so saved graphs
  migrate instead of 400-ing.
- **Built-in modes never run as graphs.** `flat`/`pipeline`/`cascade`/`router` reject
  `edges`/`rounds` on `PUT /api/modes/<m>/agents` (HTTP 400; `edges:null` still clears),
  and edges left on one by an older `swarm-config.json` are ignored at dispatch with an
  `⚠️ ignoring N saved edges` line. A drawn topology runs as its own graph mode — a
  named `/api/graphs` preset, or the scratch `graph-<pattern>` the UI saves on Launch.
  `/api/modes` reports `kind: builtin|graph` and `base_mode`. Before this, the UI
  stamped the Fan-out card's edges onto `flat`, which then ran as a 3-layer DAG.
  Every wizard card except Swarm draws default edges, so those cards launch as
  `graph-<pattern>` (e.g. Router runs as a DAG, not the classifier) — pick Swarm or
  clear the edges to run a built-in mode.
