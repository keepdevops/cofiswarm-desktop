# Mac GPU Memory Pool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Apple Silicon, the proxy's memory budget sizes llama.cpp and MLX against the GPU memory limit macOS actually enforces, just as Linux sizes against an NVIDIA card's VRAM. It refuses a roster whose model weights alone cannot fit, instead of letting it fail at model load.

**Architecture:** A probe reads the limit: `iogpu.wired_limit_mb` if set, otherwise Metal's `recommendedMaxWorkingSetSize`, loaded with `dlopen`, so neither build needs new link flags. `proxy_memory_budget_apply.cpp` then gives the Mac the same `vram` pool Linux has. The pure planner learns that a Mac's `vram` pool and `ram` pool share physical memory. Configure refuses the roster when that pool's weights exceed it. `host_memory_snapshot()` exposes the limit so the UI's memory panel can show it.

**Tech Stack:** C++17 (proxy, plain `.cpp`, no Objective-C++ file), the Objective-C runtime via `dlopen`/`dlsym`, React (UI panel), assert-based C++ tests built by `build_cpp_tests.sh`, and vitest.

**Spec:** Item 1 of the 2026-11-16 recommendation: "Mac: use Metal's GPU memory limit as the GPU pool, and check that the models fit before launching (refuse with a clear message). Log chip and memory; never branch on chip name."

## Decisions made in this plan (confirm when reviewing)

- **The Mac's pool is named `vram`, the same as on Linux**, so logs, tests and docs describe one model of memory. On a Mac its `total` and `usable` are both the GPU limit, with no extra margin, because Metal already holds the OS share back. A 512 MiB overhead per server is still counted, as it is today.
- **The pool rule is the same on both platforms:** groups on the GPU (`on_gpu(g)`) go to `vram` and pinned ones to `ram`. On a Mac, every pin is lifted first, so in practice all llama groups land in `vram`. MLX weights move from a `ram` reservation to a `vram` reservation on a Mac, since MLX runs on Metal.
- **Refusal applies only to the Mac's `vram` pool.** Linux behaviour does not change in this plan; if the vLLM plan wants a fit check, it adds one. The refusal is HTTP 422 with `{"error": …}` and a `[Configure] REJECTED:` log line, the same pattern as the 400s for invalid agents. `MATRIX_MEMORY_BUDGET=off` still skips the whole budget, refusal included.
- **`MATRIX_GPU_LIMIT_MB` overrides the probe.** It is the test hook and a user escape hatch, named like the other `MATRIX_*` variables. Precedence: `MATRIX_GPU_LIMIT_MB`, then `iogpu.wired_limit_mb` when greater than 0, then Metal, then unknown. When unknown, the Mac falls back to today's behaviour: a `ram` pool at 78%, with no refusal.

## Global Constraints

- The proxy links only the standard library and pthreads. Add no `-framework`, no `.mm` file and no new library to either build. `build_cpp_binaries.sh` and CMake both read `ccc_scripts/yyyyy/native-sources.list`.
- New source files go in `native-sources.list` with role `proxy`. `host_memory.cpp` is also in role `coordinator`, so the probe needs role `coordinator` too.
- Never branch on chip name. The chip name is only logged (`machdep.cpu.brand_string`).
- Plans stay deterministic: use the limit and the total, never free memory.
- Every failure path logs. If the probe fails, it logs once per process with the reason and returns "unknown".
- Each file stays at 250–300 LOC or less. `proxy_memory_budget_apply.cpp` is at 181 lines.
- Tests are local only (`ccc_test/` and `build_cpp_tests.sh` are gitignored). Never `git add -f` them.
- Commit messages have no Claude trailer.
- C++ test binaries build into `ccc_code/cpp/yyyyy/build-tests/`.

## Review Focus

1. **An identical reconfigure must not respawn.** The diff re-plans the running roster with `log=false`, so the probe must return the same value on every call. Test: `diff_replan_is_stable_with_vram_pool` (Task 3, by hand: run Launch twice and expect `roster + servers unchanged`).
2. **Prompt cache on a Mac must leave room for GPU weights and KV.** Without the shared-memory subtraction, `--cache-ram` would hand out RAM the GPU already uses, which is the original 32 GB-on-36 GB bug in a new form. Test: `unified_cache_subtracts_vram_use` (Task 2).
3. **An unreadable limit must not refuse anything.** Test: `unknown_vram_pool_never_refuses` (Task 2). Task 3 also checks by hand with `MATRIX_GPU_LIMIT_MB` unset and the probe stubbed off.
4. **A roster with only MLX and vLLM agents must not trip the refusal** when no llama groups exist (apply returns early today). Test: `refusal_counts_reserved_mlx_weights` (Task 2). It checks that MLX weights alone over the limit are refused, and that a roster under the limit is not.
5. **An admin-raised `iogpu.wired_limit_mb` must win over Metal's recommendation**, or users who raised the limit get refused. Test: `gpu_limit_precedence` (Task 1).

---

### Task 1: GPU limit probe

**Files:**
- Create: `ccc_code/cpp/yyyyy/cpp_core/src/gpu_memory_limit.h`, `gpu_memory_limit.cpp`
- Modify: `ccc_scripts/yyyyy/native-sources.list` (add `gpu_memory_limit.cpp` for roles `proxy` and `coordinator`)
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/host_memory.cpp`: add `gpu_limit_gb` (a number or null) and `gpu_limit_source` (`"env"|"sysctl"|"metal"|"none"`) to the JSON on every OS
- Test (local only): `ccc_test/cpp/test_gpu_memory_limit.cpp`, plus a build entry in `ccc_scripts/yyyyy/build_cpp_tests.sh`

**Interfaces:**
- Produces:
  - `struct GpuLimit { double bytes = 0; std::string source = "none"; };`
  - `GpuLimit resolve_gpu_limit(const char* env_mb, long sysctl_mb, double metal_bytes);`: pure, implements the precedence. Values ≤ 0 or unparsable count as absent; an unparsable env value logs `[GpuLimit] ignoring MATRIX_GPU_LIMIT_MB=<v>`.
  - `GpuLimit gpu_memory_limit();`: gathers the inputs and caches them for the life of the process. Off Apple, it returns `{0, "none"}` unless `MATRIX_GPU_LIMIT_MB` is set.
  - `double metal_recommended_working_set();`: Apple only. It `dlopen`s `/usr/lib/libobjc.A.dylib` and `/System/Library/Frameworks/Metal.framework/Metal`, then calls `MTLCreateSystemDefaultDevice` and `recommendedMaxWorkingSetSize` through `objc_msgSend` cast to the exact signature. It returns 0 and logs the failing step if anything fails.

- [ ] **Step 1: Write the failing tests** in `test_gpu_memory_limit.cpp`:
  - `gpu_limit_precedence`: `resolve_gpu_limit("8192", 30000, 28.0*GiB)` gives `{8192*MiB, "env"}`. `(nullptr, 30000, 28*GiB)` gives `{30000*MiB, "sysctl"}`. `(nullptr, 0, 28*GiB)` gives `{28*GiB, "metal"}`. `(nullptr, 0, 0)` gives `{0, "none"}`. `("abc", 0, 5*GiB)` gives `{5*GiB, "metal"}`.
  - `metal_probe_on_this_mac` (only `#if __APPLE__`): `metal_recommended_working_set()` is greater than 0 and at most the `hw.memsize` total.
  - `gpu_memory_limit_is_cached`: two calls return equal bytes.
- [ ] **Step 2:** Run `bash ccc_scripts/yyyyy/build_cpp_tests.sh` and expect the build to fail (header missing).
- [ ] **Step 3:** Implement the header, the `.cpp`, the `native-sources.list` lines and the `host_memory.cpp` fields.
- [ ] **Step 4:** Build again, then run `ccc_code/cpp/yyyyy/build-tests/test_gpu_memory_limit` and expect all tests to pass. On this M3 Max, the probe should report about 28,753 MiB.
- [ ] **Step 5:** Run `npm run build:bin`, then `curl -s 127.0.0.1:3002/api/memory` on a running stack. It should show `gpu_limit_gb` ≈ 28.1 and `"gpu_limit_source":"metal"`.
- [ ] **Step 6:** Commit the header, the `.cpp`, `native-sources.list` and `host_memory.cpp`: "Read the Mac GPU memory limit (Metal / iogpu.wired_limit_mb)".

### Task 2: Planner support for a pool that shares host RAM, and the fit verdict

**Files:**
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/proxy_memory_budget.h`, `proxy_memory_budget.cpp`
- Test (local only): `ccc_test/cpp/test_memory_budget.cpp` (add cases; the existing 8 must still pass unchanged)

**Interfaces:**
- Produces:
  - `Pool` gains `bool shares_host_ram = false;`.
  - `PoolSummary` gains `bool weights_exceed = false;`. It is set when `known` and `weights_bytes + reserved > total usable`. Here `weights_bytes` already includes the per-server overhead, and `reserved` is the pool's `reserved_bytes`.
  - Prompt-cache step: `left = ram.usable − ram.weights − ram.kv − Σ over pools with shares_host_ram (weights + kv + reserved)`.
  - `Decision.note` for groups in a pool that is over: `"weights alone exceed the vram budget (<w> GB > <u> GB)"`.

- [ ] **Step 1: Write the failing tests:**
  - `unified_cache_subtracts_vram_use`: on a 36 GB Mac, `ram` = 36×0.78 and `vram` = 28 GB with `shares_host_ram=true`. One group in `vram` has 10 GB of weights and 2 GB of KV. Expect `cache_ram_mib` = floor(((28.08 − 10.5 − 2) GB)/256 MiB)×256, capped at 8192. Compute the expected value in the test from the same constants, and assert that it is smaller than the result with `shares_host_ram=false`.
  - `vram_weights_exceed_sets_flag`: a 16 GB Mac with `vram` = 10.7 GB and two groups of 9 and 3 GB. Expect `plan.pools["vram"].weights_exceed == true`, and both notes contain `weights alone exceed the vram budget`.
  - `unknown_vram_pool_never_refuses`: with `vram` total 0, expect `weights_exceed == false` and the notes to say `total unknown`.
  - `refusal_counts_reserved_mlx_weights`: `vram` = 10 GB, `reserved_bytes` = 9 GB, plus one 2 GB group. Expect `weights_exceed == true`. The same setup with 5 GB reserved gives `false`.
- [ ] **Step 2:** Build and run `test_memory_budget`. Expect FAIL, because the fields don't exist yet.
- [ ] **Step 3:** Implement it. Linux plans must be byte-identical, because `shares_host_ram` defaults to false.
- [ ] **Step 4:** Run `test_memory_budget`. All 12 tests should pass.
- [ ] **Step 5:** Commit `proxy_memory_budget.h` and `.cpp`: "Budget planner: pools that share host RAM, and a weights-fit verdict".

### Task 3: Apply the GPU pool on the Mac and refuse what cannot fit

**Files:**
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/proxy_memory_budget_apply.h`, `.cpp`
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/proxy_configure.cpp:66`

**Interfaces:**
- Consumes: `gpu_memory_limit()` (Task 1); `Pool::shares_host_ram` and `PoolSummary::weights_exceed` (Task 2).
- Produces: `std::string proxy_apply_memory_budget(std::map<int, PortGroup>& pgs, bool log = true);`. It returns an empty string when the roster can be served, otherwise the refusal message:
  `GPU memory: model weights need <w> GB but this Mac's GPU limit is <u> GB (<source>). Choose smaller models, run fewer distinct models, or set MATRIX_MEMORY_BUDGET=off to launch anyway.`
  It returns `""` when the budget is off. The diff caller (`proxy_configure_diff.cpp:106`) ignores the result.

- [ ] **Step 1:** In `proxy_apply_memory_budget`, on Apple:
  - when `gpu_memory_limit().bytes > 0`, set `pools["vram"] = {limit, limit, 0}` with `shares_host_ram=true`;
  - choose each group's pool with `on_gpu(g)` on both platforms;
  - reserve MLX weights in `vram` when that pool exists, otherwise in `ram`;
  - add one log line: `[Budget] GPU limit <x> GB (<source>) on <brand_string>, <total> GB unified`.
  Off Apple, nothing changes.
- [ ] **Step 2:** Return the refusal message when `plan.pools["vram"].weights_exceed && pools["vram"].shares_host_ram`. In `proxy_configure.cpp`, when the result is non-empty, log `[Configure] REJECTED: <msg>` and return `{false, 422, {{"error", msg}}}` before the diff. Nothing is spawned or killed.
- [ ] **Step 3:** Run `npm run build:bin && bash ccc_scripts/yyyyy/build_cpp_tests.sh`, and run `test_memory_budget` and `test_gpu_memory_limit` (PASS).
- [ ] **Step 4: Verify by hand on this Mac.** Bring the stack up with `./ccc_scripts/brewctl up --no-index`, then `grep '\[Budget\]' ~/.matrix/run/logs/proxy.log` (or the repo `logs/proxy.log` for brewctl). Expect:
  - `GPU limit 28.1 GB (metal) on Apple M3 Max, 36.0 GB unified`;
  - `pool vram: 28.1 GB total`;
  - every llama group showing `(vram, …)`.
  Press Launch a second time and expect `roster + servers unchanged`.
- [ ] **Step 5: Verify the refusal.** Run `brewctl down`, then `MATRIX_GPU_LIMIT_MB=8192 ./ccc_scripts/brewctl up --no-index`. Expect `[Configure] REJECTED: GPU memory: model weights need 19.7 GB but this Mac's GPU limit is 8.0 GB (env)…` (17.7 GB of weights plus 4 × 0.5 GB overhead), with no llama-server spawned (`brewctl check` shows 0). Then `brewctl down`.
- [ ] **Step 6:** Commit `proxy_memory_budget_apply.{h,cpp}` and `proxy_configure.cpp`: "Size the Mac against its GPU limit and refuse rosters that cannot fit".

### Task 4: UI memory panel shows the GPU limit

**Files:**
- Modify: `ccc_ui/src/components/SwarmConfig.risk.js`: `resolveRamBudget` returns `gpuLimitGb` and `gpuLimitSource`. When `gpu_limit_gb` is a positive number, `warnGb` = `gpu_limit_gb`; otherwise it stays `total × RAM_WARN_RATIO`.
- Modify: `ccc_ui/src/layouts/coordinator/CoordinatorMemoryPanel.jsx:82`. With a limit, the header reads `~X GB projected · GPU limit Y GB (metal) of Z GB · ~H GB headroom`, where headroom is measured against the GPU limit. Without one, the current text is unchanged.
- Test (local only): `ccc_ui/src/components/SwarmConfig.risk.test.js` (add cases)

- [ ] **Step 1: Write the failing tests:**
  - `resolveRamBudget uses gpu_limit_gb for warnGb`: input `{ok:true,total_gb:16,gpu_limit_gb:10.7,gpu_limit_source:'metal'}` gives `warnGb === 10.7` and `gpuLimitGb === 10.7`.
  - `resolveRamBudget keeps ratio without a limit`: `{ok:true,total_gb:36}` gives `warnGb === 36*0.78` and `gpuLimitGb === null`.
- [ ] **Step 2:** Run `npx vitest run ccc_ui/src/components/SwarmConfig.risk.test.js` and expect FAIL.
- [ ] **Step 3:** Implement both files.
- [ ] **Step 4:** Run `npm test` and `npm run lint` (both PASS).
- [ ] **Step 5:** Run `/verify` against the live stack (do not press Launch). The memory panel header should contain `GPU limit 28 GB (metal) of 36 GB`.
- [ ] **Step 6:** Commit both UI files: "Memory panel: show the Mac GPU limit as the budget".

### Task 5: Docs and the shipped build

**Files:**
- Modify: `ccc_code/cpp/CLAUDE.md`, "Memory budget" section. Replace the Pools bullet with the Mac GPU pool and its precedence, add the refusal and `MATRIX_GPU_LIMIT_MB`, and keep the CPU-pin text.
- Modify: `docs/install-npm-macos.md`, troubleshooting. Add a row for `Launch refused: GPU memory: model weights need …` that explains the GPU limit and the three ways out.

- [ ] **Step 1:** Edit both docs.
- [ ] **Step 2:** With the stack down, commit, run `bash ccc_scripts/build-dist.sh` (expect `verify-dist OK`), then `node dist/cofiswarm-desktop.mjs`. Press Launch in the UI and check the `[Budget] GPU limit` line, then Ctrl-C.
- [ ] **Step 3:** Commit the docs: "Document the Mac GPU memory pool".
