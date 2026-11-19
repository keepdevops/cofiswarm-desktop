# C++ proxy and coordinator

## Memory budget

llama-server memory is sized from the machine at `/api/configure` (`proxy_memory_budget*`, `gguf_kv_shape`).
Each decision is logged as one `[Budget]` line per group in `logs/proxy.log`.

- **KV size:** bytes per token come from each GGUF's header (layers × KV heads × K+V length × cache-type bytes).
- **Pools:** `ram` is total × 0.78 (the UI's warn ratio). `vram` holds groups on the GPU. On Linux/NVIDIA it is
  the card's total − 1 GiB. vLLM's `gpu_mem_util` slice is reserved out of it (see vLLM share below).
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
- **vLLM share (Linux, `vllm_budget.h`, `proxy_vllm_budget_apply.cpp`):** each vLLM server's
  `--gpu-memory-utilization` and `--max-model-len` are calculated, not a flat 0.75 and the roster's context.
  Need = safetensors on disk + 1.5 GiB overhead + KV for slots (`parallel`, else agents on the server) ×
  length; KV/token = 2 × layers × KV heads × head_dim × 2 bytes (1 with `--kv-cache-dtype fp8*`), from the
  model's `config.json` (`vllm_model_shape.cpp`, a `check_layers` EXEMPT read). All vLLM servers together
  stay within 0.90 of the card (`MATRIX_VLLM_MAX_UTIL`, clamped 0.50–0.98); utilisation rounds up to 0.01.
  When KV does not fit, every calculated length shrinks by one factor (step 256, floor min(2048, request)).
  An agent's explicit `gpu_mem_util` is kept (`PortGroup::gpu_mem_util_explicit`), and so is 0.75 for a
  model whose `config.json` can't be read; both count against the cap. Weights + overhead over the budget,
  or KV that won't fit even at the floor, answers 422 (`[Configure] REJECTED: vLLM: <model> — …`) before
  anything is spawned. One `[Budget] vLLM :<port> … util … (calculated|roster) len … -> …` line per server.
  A refusal still lets the llama groups be budgeted, so the diff's re-plan stays stable. MLA models
  (`kv_lora_rank` in `config.json`) are sized from the latent: layers × (kv_lora_rank + qk_rope_head_dim).
  macOS never runs vLLM and keeps the roster's share as a reservation. `VRAM` is the pool's total, which sums
  every NVIDIA card: a multi-GPU host is not sized per card.
- **Served context (`served_context.h`):** when the budget shrinks what a server serves (vLLM's
  `--max-model-len`, llama's `ctx_cap`), the active config gets `served_context` on those agents and the
  coordinator's `context_window` (synthesis budget) takes the lower value. The roster's `context` is never
  rewritten (the diff rebuilds from it), and `PUT /api/roster` strips the field before saving.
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

## Built-in modes never run as graphs

- `flat`/`pipeline`/`cascade`/`router` reject `edges`/`rounds` on `PUT /api/modes/<m>/agents` (HTTP 400;
  `edges:null` still clears). Edges left on one by an older `swarm-config.json` are ignored at dispatch with an
  `⚠️ ignoring N saved edges` line.
- A drawn topology runs as its own graph mode: a named `/api/graphs` preset, or the scratch `graph-<pattern>`
  the UI saves on Launch. `/api/modes` reports `kind: builtin|graph` and `base_mode`.
- Every wizard card except Swarm draws default edges, so those cards launch as `graph-<pattern>` (Router runs
  as a DAG, not the classifier). Pick Swarm or clear the edges to run a built-in mode.
