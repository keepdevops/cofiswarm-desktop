# vLLM GPU Sizing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status: implemented on `feat/vllm-gpu-sizing` (2026-11-18), built and unit-tested on macOS. Not merged: Task 3 Step 3, the hand check on the Linux 3080 Ti, is still to do.** Line numbers below are from when the plan was written; tests now live in `TESTS/compute/cpp/` and `TESTS/compute/python/`.

**Goal:** On Linux/NVIDIA, each vLLM server's `--gpu-memory-utilization` and `--max-model-len` are calculated from the card and the model rather than fixed at 0.75 and the roster's context. All vLLM servers on a card fit together, and a card or a vLLM build that can't run the model is refused with a clear message. This covers cards from 8 GB (RTX 5060) to 32 GB (RTX 5090).

**Architecture:** A pure planner, `plan_vllm_shares()`, sits beside `plan_memory_budget()`. It takes each vLLM group's weights (the model directory's size), KV bytes per token (from the model's `config.json`), slots and requested length, plus the card's VRAM, and returns a utilisation fraction and a max-model-len for each group. Configure applies it before spawn, and the llama budget then reserves the computed slices instead of 0.75 × VRAM. A one-time check in the `matrix-vllm` env compares the card's compute capability with the PyTorch build's architectures.

**Tech Stack:** C++17 proxy (nlohmann json for `config.json`), `nvidia-smi`, Python (`matrix-vllm` env, torch), assert-based C++ tests and pytest.

**Spec:** Item 2 of the 2026-11-16 recommendation: "Read card VRAM and compute capability, not its name. Calculate `--gpu-memory-utilization` per server from weights + KV for the requested context and slots + overhead, summing to at most 0.90 across vLLM servers; reduce `--max-model-len` before refusing. Check compute capability against the vLLM/PyTorch build (Blackwell sm_120 needs CUDA 12.8+); prefer AWQ/GPTQ below 8.9. Keep catalogue VRAM measurements as a cross-check."

## Decisions made in this plan (confirm when reviewing)

- **A `gpu_mem_util` set explicitly in the roster is kept**, and logged as `(roster)`. Only the default is calculated. This needs a `gpu_mem_util_explicit` flag on `PortGroup`, because the struct defaults the field to 0.75 (`proxy_configure_internal.h:9`).
- **The cap is 0.90 of VRAM in total across vLLM servers.** It leaves room for the CUDA context and display. `MATRIX_VLLM_MAX_UTIL` overrides it, within 0.50–0.98.
- **Overhead per vLLM server is 1.5 GiB** (CUDA graphs, activations). It is a constant in the planner, tuned against the 3080 Ti measurements in the catalogue.
- **KV per token is `2 × num_hidden_layers × num_key_value_heads × head_dim × dtype_bytes`.** `head_dim` defaults to `hidden_size / num_attention_heads`. `dtype_bytes` is 2 unless the roster passes `--kv-cache-dtype fp8` in `extra_args` (then 1). If `config.json` can't be read, the server keeps 0.75 and the requested length, with a `[Budget]` warning.
- **The quantisation hint is advisory only.** A card below compute capability 8.9 running an FP8 model gets a warning line, not a refusal, because vLLM may still run it through weight-only kernels.

## Global Constraints

- Linux only. `#if !defined(__APPLE__)` guards the probe and the planner call; macOS never runs vLLM.
- Plans are deterministic, based on `memory.total`, never free memory.
- Every failure logs. If `nvidia-smi` or `config.json` can't be read, behaviour falls back to today's and says so.
- Each file stays at 250–300 LOC or less. Tests are local only. Commit messages have no Claude trailer.
- The engine kill list in `lifecycle/reap.py` is untouched; this plan changes only sizing.

## Review Focus

1. **Two vLLM servers on one card must sum to at most the cap.** Today, two at 0.75 ask for 1.5. Test: `two_servers_split_under_cap`.
2. **A model whose weights alone exceed the cap must be refused before spawn**, rather than vLLM failing after minutes of loading. Test: `weights_over_cap_refused`.
3. **Reducing max-model-len must respect a floor.** It never goes below 2048 or the roster's request, whichever is smaller, and rounds down to 256. Test: `max_model_len_floor_and_step`.
4. **The diff must stay stable.** The calculated slice is part of the group signature, so an unchanged roster plans the same and does not respawn. This is checked by hand in Task 3.
5. **A card that the PyTorch build can't drive** (for example, a 50-series card with a cu121 build) must produce one clear error at configure, not a crash. Test: `arch_check_reports_missing_sm` (pytest, with `torch.cuda` stubbed).

---

### Task 1: The `plan_vllm_shares` planner (pure)

**Files:** Create `cpp_core/src/vllm_budget.h` and `vllm_budget.cpp`; add `native-sources.list` role `proxy`. Test (local only): `TESTS/cpp/test_vllm_budget.cpp`.

**Interfaces:**
- Produces:
  - `struct VllmGroup { int port; double weight_bytes; double kv_bytes_per_token; int slots; int requested_len; double explicit_util; /* <0 = calculate */ };`
  - `struct VllmDecision { double util; int max_len; bool shrunk; bool refused; std::string note; };`
  - `std::map<int, VllmDecision> plan_vllm_shares(const std::vector<VllmGroup>&, double vram_bytes, double cap = 0.90);`

- [ ] **Step 1: Write the failing tests:**
  - `single_7b_awq_on_12gb`: 12 GiB of VRAM, 5.2 GB of weights, 57,344 bytes of KV per token, 1 slot, length 16,384. Expect `util ≈ (5.2 + 0.94 + 1.5)/12` within 0.01, and `max_len == 16384`.
  - `two_servers_split_under_cap`: two such groups on 12 GiB. The sum of `util` is at most 0.90, and the lengths shrink by the same factor.
  - `weights_over_cap_refused`: 15 GB of weights on 8 GiB gives `refused == true`, and the note contains `weights`.
  - `explicit_util_kept`: `explicit_util = 0.6` gives `util == 0.6`, and the note contains `roster`.
  - `max_model_len_floor_and_step`.
  - `zero_vram_leaves_defaults`: `util == 0.75` and the length is unchanged.
- [ ] **Step 2:** Run the test build and expect FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Expect PASS.
- [ ] **Step 5:** Commit: "vLLM budget planner: per-server GPU share and max-model-len".

### Task 2: Inputs. Card VRAM, model size and KV geometry

**Files:** Create `cpp_core/src/vllm_model_shape.h` and `.cpp` (read `config.json`, and size the directory's `*.safetensors`). Modify `proxy_configure_internal.h` (`gpu_mem_util_explicit`) and the place where the agent's `gpu_mem_util` is parsed (`proxy_configure_ports_build.cpp`) to set it. Test (local only): `TESTS/cpp/test_vllm_model_shape.cpp`, using fixture `config.json` files for Qwen2.5-7B (GQA) and a model with an explicit `head_dim`.

**Interfaces:**
- Produces: `struct VllmShape { bool ok; double weight_bytes; double kv_bytes_per_token; std::string error; };` and `VllmShape read_vllm_shape(const std::string& model_dir, bool fp8_kv);`

- [ ] **Step 1: Write the tests:**
  - `qwen7b_gqa_kv`: 28 layers, 4 KV heads, head_dim 128 gives 57,344 bytes per token in fp16.
  - `explicit_head_dim_wins`.
  - `missing_config_reports_error`.
  - `weights_sum_safetensors_only`.
- [ ] **Step 2:** Run and expect FAIL. Implement. Run and expect PASS.
- [ ] **Step 3:** Commit: "Read vLLM model size and KV geometry from config.json".

### Task 3: Apply at configure, reserve the computed slices, and refuse what doesn't fit

**Files:**
- Modify `proxy_memory_budget_apply.cpp`. The vLLM branch reserves `decision.util × vram_total` instead of `g.gpu_mem_util × vram_total`, and the call to `plan_vllm_shares` happens first.
- Modify `proxy_configure_spawn.cpp:55-65` to pass the decided util and max_len.
- Modify `proxy_configure.cpp` to refuse with 422 and `[Configure] REJECTED: vLLM: <model> needs <w> GB of weights; this card's vLLM budget is <c> GB` when any decision is `refused`.

- [ ] **Step 1:** Implement it, with one `[Budget] vLLM :<port> <model> util <u> (<calculated|roster>) len <req> -> <len> — <note>` line per server.
- [ ] **Step 2:** Run the C++ tests (PASS) and `npm run build:bin`.
- [ ] **Step 3: Verify by hand on the Linux 3080 Ti host,** using its existing vLLM profile, after reading `docs/roster-profiles.md`.
  - `brewctl up --engine vllm` and expect a `[Budget] vLLM` line with util below 0.90.
  - Launch twice and expect `unchanged`.
  - Set `MATRIX_VLLM_MAX_UTIL=0.3`. Expect a refusal or a shorter length, as the numbers dictate.
  - `brewctl down`, then check `nvidia-smi` to confirm the card is free.
- [ ] **Step 4:** Commit: "Size vLLM servers from the card and refuse what cannot fit".

### Task 4: Check the card's compute capability against the PyTorch build

**Files:** Modify `COMPUTE/orchestration/lifecycle/_env.py` (or a new `lifecycle/vllm_arch.py` if `_env.py` would go past 300 lines) to add `vllm_arch_problem(python: str) -> str | None`. It runs the `matrix-vllm` python with `-c` to print `torch.cuda.get_device_capability()`, `torch.cuda.get_arch_list()` and `torch.version.cuda`. It returns a message when `sm_<maj><min>` is not covered, plus the advisory FP8 line below 8.9. Call it from `brewctl check` and before a vLLM launch. Test (local only): `TESTS/python/test_vllm_arch.py`.

- [ ] **Step 1: Write the tests,** with the subprocess output stubbed:
  - `arch_check_reports_missing_sm`: capability (12, 0) with an arch list `['sm_80','sm_86','sm_90']` gives a message containing `sm_120` and `CUDA 12.8`.
  - `arch_check_ok`: (8, 6) with a list containing `sm_86` gives `None`.
  - `arch_check_unreadable`: a subprocess failure gives a message naming the python path. It is logged, not raised.
- [ ] **Step 2:** Run and expect FAIL. Implement. Run `python3 -m pytest -q TESTS/python/test_vllm_arch.py` and expect PASS.
- [ ] **Step 3:** Commit: "Check the GPU's compute capability against the vLLM PyTorch build".

### Task 5: Docs

- [ ] **Step 1:** Update `COMPUTE/cpp/CLAUDE.md` (Memory budget: the vLLM share, the cap, `MATRIX_VLLM_MAX_UTIL`, the refusal) and `ccc_scripts/CLAUDE.md` (vLLM backend: the arch check).
- [ ] **Step 2:** Commit: "Document vLLM GPU sizing".
