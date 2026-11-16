# `cofiswarm-desktop models` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An npm or tarball install of Cofiswarm Desktop can download the models its roster needs, and says at startup which ones are missing, without a source checkout.

**Architecture:** A new `ccc_scripts/bin/models.mjs` compares the roster that will start with the files in `MATRIX_MODEL_DIR` and maps each missing file to its entry in the catalogue. `cofiswarm-desktop models` uses it to pick catalogue ids and then runs the existing `models_hf.sh` downloader, which now ships in the package. The launcher calls the same module at startup and prints one line. The downloader logic is not rewritten; `models_hf.sh` and `model_catalog.py` stay the single source.

**Tech Stack:** Node ≥ 22 ESM, stdlib only (no new npm deps); bash + curl + `python3 -I` (any 3.x, stdlib) for `models_hf.sh`; `node:test` for tests.

**Spec:** The items agreed in conversation on 2026-11-16:
1. a `cofiswarm-desktop models` subcommand with `--list`, shipped with the catalogue and downloader;
2. a startup check printing one line that names the missing roster models and the fetch command;
3. step 4 of `docs/install-npm-macos.md` uses it instead of "from a checkout".
4. (added 2026-11-16) before downloading, `models` checks that the roster fits this machine's GPU budget, by memory size and never by chip or card name, so nobody downloads 17.7 GB only to have Launch refused;
5. (added 2026-11-16) `MATRIX_GPU_LIMIT_MB` is honoured by the Linux proxy too, so the override means the same thing on every OS.

## Decisions made in this plan (confirm when reviewing)

- **No arguments fetches the roster's models, not the catalogue defaults.** The stock roster needs 4 files (17.7 GB). The catalogue's `default: true` llama set is 13 files (65.8 GB). `--defaults` fetches the catalogue default set, and `--model ID`, `--skip ID`, `--all` and `--tag T` pass through to `models_hf.sh` unchanged.
- **The CLI downloads from `https://huggingface.co` by default.** `models_hf.sh` defaults to `https://hf-mirror.com`, a third-party mirror. A shipped product should not send users there without saying so. The CLI sets `MODELS_HF_BASE=https://huggingface.co` unless the user already set it. `models_hf.sh` keeps its own default for checkout users.
- **The catalogue comes from `dist/python/config/model-catalog.json`.** `stage-dist.sh` already copies all of `ccc_config/` there, so it exists in both the npm and the tarball layouts. The CLI passes it as `MATRIX_MODEL_CATALOG`, which `model_catalog.py` already honours.

- **The GPU budget has one source: the proxy binary.** `proxy --print-gpu-budget` prints the `vram` pool the planner would use, as JSON, and exits. On a Mac it is the GPU limit (`MATRIX_GPU_LIMIT_MB`, `iogpu.wired_limit_mb`, then Metal). On Linux it is `MATRIX_GPU_LIMIT_MB`, else the NVIDIA card's total − 1 GiB. Node can't read Metal's limit, and a second copy of the rule would drift. Without the binary, or when it fails, `models` logs why and skips the fit check; it never blocks on a check it couldn't run. This mirrors the proxy, which refuses nothing when the limit is unknown.
- **A Mac roster that won't fit is not downloaded; Linux only warns.** On a Mac the proxy will refuse it with a 422, so the download would be wasted: `models` exits 1 with the numbers and the three ways out, and `--anyway` downloads regardless. The Linux proxy does not refuse (it shrinks context), so there the same numbers are a warning and the download goes ahead. A Mac roster with an explicit partial offload is also a warning only, because the share on the GPU can't be known before the file's layer count is.
- **The estimate matches the proxy's refusal:** each distinct GPU-resident roster model's size, plus 0.5 GiB per distinct model. A file on disk counts at its real size, a missing one at the catalogue's `size_gb`, and an uncatalogued missing one at 0, noted in the output. Agents with `gpu_layers: 0` don't count. On Linux, agents pinned with `--device none` don't either; on a Mac the pin is lifted, as in the proxy.
- **`MATRIX_GPU_LIMIT_MB` on Linux replaces the card's total, and the 1 GiB margin is not taken off it**, as on the Mac. vLLM's reservation uses the pool total, so the override covers it too.

## Global Constraints

- Platforms: macOS arm64 and Linux x64/arm64 only. Use the same code path on both.
- `cofiswarm-desktop models` must not need the C++ binaries, the venv, Docker or a running stack.
- No new npm dependencies. Validate external JSON (the roster and the catalogue) with explicit field checks that throw an `Error` naming the file and the field.
- Every catch logs with `console.error`. No empty catch blocks.
- 250–300 LOC per file. `cofiswarm-desktop.mjs` is 327 lines today, and Task 1 brings it under 300 before anything is added.
- Tests are local only: `ccc_test/` is gitignored. Never `git add -f` a test, and check `git diff --cached --name-only` before every commit.
- Commit messages have no Claude trailer.
- Internal names keep `matrix` (`MATRIX_MODEL_DIR`, `MATRIX_MODEL_CATALOG`). Customer-facing text says Cofiswarm Desktop.
- The model directory resolves the same way the C++ does: `MATRIX_MODEL_DIR`, else `modelDir.default` from `stack-defaults.json`. Roster paths starting with `${MATRIX_MODEL_DIR}`, `modelDir.default` or any `modelDir.legacy` root are rewritten to that directory (mirrors `path_expand`).

## Review Focus

1. **Roster agents that are not llama GGUF** (MLX repo ids, vLLM dirs, an agent with no `model`) must be ignored by the check, not reported as missing. Test: `rosterModels ignores mlx, vllm and model-less agents` (Task 2).
2. **A missing file that is not in the catalogue** (a user's own GGUF) must be named as "not in the catalogue, place it yourself", and must not make `models` fail before it downloads the files it can fetch. Tests: `planMissing marks uncatalogued files` (Task 2) and `models fetches catalogued and reports uncatalogued` (Task 3).
3. **`models` with nothing missing** must exit 0 and say so, without calling the downloader. Test: `models with nothing missing exits 0 without curl` (Task 3).
4. **A malformed roster or catalogue at startup** must not stop the stack from starting. The check logs an error line and the launch continues. Test: `startupModelLine returns an error line for unreadable roster` (Task 2). Task 4 verifies the launcher by hand.
5. **Old configs with legacy roots** (`/opt/matrix/models/...`, `/Users/Shared/llama/models/...`) must resolve into `MATRIX_MODEL_DIR` exactly as the proxy does, or the check reports files the proxy would find. Test: `rosterModels rewrites legacy roots` (Task 2).
6. **A missing or failing proxy binary** must not stop `models` from downloading: it prints `cannot check fit: <reason>` and continues. Test: `fit check skipped without binary` (Task 4).
7. **The budget the CLI checks must be the one the proxy plans with.** Same rule, one code path: `vram_pool_from()` is pure and used by both the planner and `--print-gpu-budget`. Tests: `vram_pool_*` (Task 4).

---

### Task 1: Move argument and config helpers out of the launcher

Refactor only, with no change in behaviour. This makes room under 300 LOC and gives `models` the same config resolution as a normal start.

**Files:**
- Create: `ccc_scripts/bin/cli-args.mjs`
- Modify: `ccc_scripts/bin/cofiswarm-desktop.mjs` (remove `parseArgs`, `resolveConfig`, `printHelp`, and the inline "which roster starts" logic at lines 95–101)
- Modify: `ccc_scripts/xxxxx/stage-dist.sh:60-62` (also copy `cli-args.mjs` into `dist/`)
- Modify (local only): `ccc_test/launcher/pkg-root.test.mjs` and `ui-bind.test.mjs` copy helpers, so they also copy `cli-args.mjs`

**Interfaces:**
- Produces:
  - `parseArgs(argv: string[]) -> object`: same known flags and the same exit-1 messages as today.
  - `resolveConfig(args: object, pkgRoot: string) -> string`: same resolution order.
  - `printHelp() -> void`
  - `runRosterPath(): string`: returns `~/.matrix/run/swarm-config.json`.
  - `startRoster(args: object, pkgRoot: string) -> {path: string, fresh: boolean}`: the roster the next start uses. It is the run copy when that exists and neither `--config` nor `--profile` was given (`fresh: false`), else `resolveConfig(...)` (`fresh: true`).

- [ ] **Step 1:** Record the baseline. Run `node --test ccc_test/launcher/*.test.mjs` and expect it to pass. Save `node ccc_scripts/bin/cofiswarm-desktop.mjs --help` to the scratchpad.
- [ ] **Step 2:** Create `cli-args.mjs` with the functions above, moved verbatim. Import them in the launcher, and replace lines 95–101 with `startRoster` plus `copyFileSync` when `fresh` is true. The "keeping saved roster" log line stays.
- [ ] **Step 3:** Update `stage-dist.sh` and the two test copy helpers.
- [ ] **Step 4:** Run `node --test ccc_test/launcher/*.test.mjs` (PASS), then diff `--help` against the baseline (identical). Then `wc -l ccc_scripts/bin/cofiswarm-desktop.mjs` should show fewer than 290 lines.
- [ ] **Step 5:** Commit `cli-args.mjs`, the launcher and `stage-dist.sh`: "Move launcher arg and config helpers into cli-args.mjs".

### Task 2: Roster-vs-disk model check (`models.mjs` core)

**Files:**
- Create: `ccc_scripts/bin/models.mjs`
- Modify: `ccc_scripts/xxxxx/stage-dist.sh` (copy `models.mjs` into `dist/`)
- Test (local only): `ccc_test/launcher/models.test.mjs`

**Interfaces:**
- Consumes: `startRoster` (Task 1); `stack-defaults.json` via the same three-candidate lookup as `stack-ports.mjs`. Add `export const MODEL_DIR_DEFAULTS = defaults.modelDir` to `stack-ports.mjs` instead of reading the file a second time.
- Produces:
  - `modelDir(env = process.env) -> string`
  - `loadCatalog(path: string) -> Array<{id, dir, file}>`: llama entries only. Throws `Error("<path>: entry <i>: <field> ...")` on a missing or wrong-typed `id`, `dir` or `file`.
  - `rosterModels(rosterPath: string, dir: string) -> Array<{path: string, rel: string|null, agents: string[]}>`: one row per distinct `.gguf` path. Agents whose engine/backend is not `llama` (missing counts as `llama`, matching `DEFAULT_BACKEND`), or with no `model`, are skipped. `rel` is the path relative to `dir`, or `null` when the file is outside it.
  - `planMissing(rows, catalog, exists = existsSync) -> {missing: Array<{path, rel, agents, id: string|null}>}`
  - `startupModelLine(rosterPath: string, catalogPath: string, env = process.env) -> string|null`: `null` when nothing is missing. Otherwise exactly one line (exact copy):
    `[cofiswarm-desktop] models: <n> of <m> roster model files missing (<agent count> agents affected) — fetch them with: cofiswarm-desktop models`
    If any missing file has `id === null`, append ` (<k> not in the catalogue: place them in <dir> yourself)`. If the roster or catalogue can't be read, return `[cofiswarm-desktop] models: cannot check roster models: <message>` and `console.error` the full error.

- [ ] **Step 1: Write the failing tests** in `ccc_test/launcher/models.test.mjs`. Each one uses a temp dir as `MATRIX_MODEL_DIR` and writes small roster and catalogue JSON files.
  - `rosterModels expands ${MATRIX_MODEL_DIR}`: `rel === 'medium/A.gguf'` and `agents` lists both agents that share it.
  - `rosterModels rewrites legacy roots`: `/opt/matrix/models/small/B.gguf` and `/Users/Shared/llama/models/small/B.gguf` both resolve to `<tmp>/small/B.gguf`.
  - `rosterModels ignores mlx, vllm and model-less agents`: returns `[]` for a roster of those three only.
  - `planMissing marks uncatalogued files`: with one catalogued file and one uncatalogued, both missing, the `id`s are `['a-id', null]`.
  - `planMissing skips present files`: after touching `<tmp>/medium/A.gguf`, `missing` is `[]`.
  - `loadCatalog rejects an entry without file`: throws, and the message contains `entry 0` and `file`.
  - `startupModelLine returns null when complete`, and `startupModelLine names counts and the command`: the line equals the exact copy above, with `n=2, m=3, agents=4`.
  - `startupModelLine returns an error line for unreadable roster`: the line starts with `[cofiswarm-desktop] models: cannot check roster models:`.
- [ ] **Step 2:** Run `node --test ccc_test/launcher/models.test.mjs` and expect FAIL (module not found).
- [ ] **Step 3:** Implement `models.mjs` with the interfaces above. Read the engine from `agent.engine ?? agent.backend ?? 'llama'`.
- [ ] **Step 4:** Run `node --test ccc_test/launcher/*.test.mjs` and expect PASS.
- [ ] **Step 5:** Check that `node -e "import('./ccc_scripts/bin/models.mjs').then(m=>console.log(m.startupModelLine(process.env.HOME+'/.matrix/run/swarm-config.json','dist/python/config/model-catalog.json')))"` prints the 1-of-4 Qwen-Coder line on this Mac.
- [ ] **Step 6:** Commit `models.mjs`, `stack-ports.mjs` and `stage-dist.sh`: "Add roster-vs-disk model check for the launcher".

### Task 3: `cofiswarm-desktop models` subcommand and shipping the downloader

**Files:**
- Modify: `ccc_scripts/bin/models.mjs`: add `runModels(argv, ctx) -> Promise<number>` (keep the file under 300 lines; if it would go over, put this in `ccc_scripts/bin/models-cmd.mjs`)
- Modify: `ccc_scripts/bin/cofiswarm-desktop.mjs`: dispatch `models` next to the `activate` handling, before the binary check
- Modify: `ccc_scripts/bin/cli-args.mjs`: add a `models` section to `printHelp`
- Modify: `package.json` `files`: add `ccc_scripts/models_hf.sh`, `ccc_scripts/model_catalog.py`, `ccc_scripts/model-dir.sh` and `ccc_scripts/stack-defaults.sh`
- Modify: `ccc_scripts/xxxxx/stage-dist.sh`: copy those four into `dist/scripts/`
- Test (local only): `ccc_test/launcher/models-cmd.test.mjs`

**Interfaces:**
- Consumes: everything in Task 2's Produces list, plus `startRoster` from Task 1.
- Produces: `runModels(argv: string[], ctx: {pkgRoot: string, env: object}) -> Promise<number>` (exit code).
  - The script lives at `<pkgRoot>/ccc_scripts/models_hf.sh` (npm or repo) or `<pkgRoot>/dist/scripts/models_hf.sh` (tarball), checked in that order. If neither exists, exit 1 naming both paths.
  - The catalogue is `<pkgRoot>/dist/python/config/model-catalog.json`, passed as `MATRIX_MODEL_CATALOG`.
  - `MODELS_HF_BASE` defaults to `https://huggingface.co` unless set. `MATRIX_MODEL_DIR` comes from `modelDir()`.
  - `--list`: run `models_hf.sh --list`.
  - `--defaults`: run `models_hf.sh` with no selection flags.
  - `--model`, `--skip`, `--all`, `--tag`: pass through verbatim.
  - No arguments: run `startRoster`, then `planMissing`. If nothing is missing, print `all <m> roster model files present in <dir>` and exit 0 without spawning. Otherwise print each uncatalogued file as `not in the catalogue, place it yourself: <path> (agents: …)`, spawn `models_hf.sh --model <id>…` for the catalogued ones, and exit with the script's code. If only uncatalogued files are missing, exit 1.
  - `--config` and `--profile` choose the roster, as in a normal start.
  - Unknown flags: exit 1 with `unknown models option: <x> (see --help)`.
  - The child runs with `stdio: 'inherit'`, so curl's progress bar shows.

- [ ] **Step 1: Write the failing tests** in `models-cmd.test.mjs`. Each one spawns `node ccc_scripts/bin/cofiswarm-desktop.mjs models …` with a temp `MATRIX_MODEL_DIR`, a temp `HOME` (so the run roster is under the test's control), and `MATRIX_MODEL_CATALOG` pointing at a test catalogue.
  - `models --list prints the catalogue`: exit 0, and stdout contains a test catalogue id.
  - `models with nothing missing exits 0 without curl`: run with `PATH` stripped of curl; exit 0, and stdout contains `all 1 roster model files present`.
  - `models fetches catalogued and reports uncatalogued`: start a `node:http` server on 127.0.0.1 that serves `/<repo>/resolve/main/<remote_file>` as 16 bytes, and set `MODELS_HF_BASE` to it. Expect the file at `<tmp>/small/X.gguf` with size 16, stdout to contain `not in the catalogue, place it yourself`, and exit 0 (the downloader succeeded).
  - `models rejects unknown flags`: `models --bogus` exits 1 with the exact message.
  - `models runs without binaries`: same as the nothing-missing test, but with no `dist/bin`, using the copy-launcher layout from `pkg-root.test.mjs`. Exit 0.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement `runModels`, the dispatch, the help text, the `files` entries and the `stage-dist.sh` copies.
- [ ] **Step 4:** Run `node --test ccc_test/launcher/*.test.mjs` (PASS) and `python3 -m pytest -q ccc_test/catalog` (PASS, unchanged).
- [ ] **Step 5:** Run `npm pack --dry-run --ignore-scripts --json | grep -E 'models_hf|model_catalog|model-dir|stack-defaults.sh|model-catalog.json'`. Expect all five paths.
- [ ] **Step 6:** Commit `models.mjs` (and `models-cmd.mjs` if it was split out), the launcher, `cli-args.mjs`, `package.json` and `stage-dist.sh`: "Add `cofiswarm-desktop models` to fetch the roster's models".

### Task 4: One GPU budget for the proxy and the CLI, and the fit check before download

**Files:**
- Create: `ccc_code/cpp/yyyyy/cpp_core/src/gpu_budget.h` and `gpu_budget.cpp`; add `gpu_budget.cpp` with role `proxy` only to `ccc_scripts/yyyyy/native-sources.list`
- Modify: `proxy_memory_budget_apply.cpp`: build the `vram` pool with `vram_pool_from(gpu_memory_limit(), nvidia_vram_bytes())` on both OSes; the vLLM reservation uses the pool's total
- Modify: `proxy.cpp`: `--print-gpu-budget` prints `gpu_budget_json()` and returns 0 before `matrix_env_init`
- Create: `ccc_scripts/bin/models-fit.mjs`; modify `models-cmd.mjs` (or `models.mjs`) to call it, and `cli-args.mjs` help for `--anyway`; copy `models-fit.mjs` in `stage-dist.sh`
- Test (local only): `ccc_test/cpp/test_gpu_memory_limit.cpp` (add cases), `ccc_test/launcher/models-fit.test.mjs`

**Interfaces:**
- Consumes: `GpuLimit gpu_memory_limit()` (shipped in #159); `rosterModels`, `loadCatalog`, `modelDir` (Task 2); `runModels` (Task 3).
- Produces:
  - C++: `struct VramPool { double bytes = 0; std::string source = "none"; bool shares_host_ram = false; };`
    `VramPool vram_pool_from(const GpuLimit& limit, double nvidia_bytes, bool apple);`: Apple → the limit (source as given, shares) or none. Linux → an `env` limit as-is, else `nvidia_bytes − 1 GiB` (source `nvidia`), else none.
    `std::string gpu_budget_json();`: `{"gpu_bytes":…, "source":…, "shares_host_ram":…}` for this machine.
  - Node: `readGpuBudget(pkgRoot, env) -> {gpuBytes, source, sharesHostRam} | {error: string}`: runs `<pkgRoot>/dist/bin/proxy --print-gpu-budget` (5 s timeout) and validates the three fields.
  - `fitEstimate(rows, catalog, budget, dir, stat = statSync) -> {needBytes, unknown: string[], partial: boolean, fits: boolean}`, with `rows` from `rosterModels` extended to carry each agent's `gpu_layers` and `extra_args`.
  - Exact copy:
    - won't fit, Mac: `[cofiswarm-desktop] models: this roster needs about <W> GB of GPU memory but this machine's GPU limit is <L> GB (<source>). Launch would be refused. Choose smaller models, run fewer distinct models, or pass --anyway to download regardless.` → exit 1, nothing downloaded.
    - won't fit, Linux or partial offload: the same numbers, ending `Context will be cut to fit.` (Linux) or `Partially offloaded models may still fit.` → continue.
    - fits: `[cofiswarm-desktop] models: fits — about <W> of <L> GB GPU memory (<source>)`.
    - unknown budget: `[cofiswarm-desktop] models: cannot check fit: <reason>` (also `console.error`ed) → continue.

- [ ] **Step 1: Write the failing C++ tests** in `test_gpu_memory_limit.cpp`:
  - `vram_pool_apple_uses_limit`: `{28 GiB, "metal"}` with `apple=true` gives 28 GiB, `metal`, shares.
  - `vram_pool_apple_unknown_is_none`: a 0 limit gives 0 and `none`, even with `nvidia_bytes` set.
  - `vram_pool_linux_env_overrides_card`: `{8 GiB, "env"}` and a 12 GiB card give 8 GiB, `env`, no share.
  - `vram_pool_linux_card_minus_margin`: no limit and a 12 GiB card give 11 GiB, `nvidia`.
  - `vram_pool_linux_none`: nothing gives 0 and `none`.
- [ ] **Step 2:** Build the test and expect FAIL (undeclared `vram_pool_from`). Implement `gpu_budget.*`, switch `apply.cpp` to it, and add `--print-gpu-budget`. Run the test and `test_memory_budget` (all PASS), then `npm run build:bin`.
- [ ] **Step 3:** Check by hand: `dist/bin/proxy --print-gpu-budget` prints `metal` and about 30.1e9 bytes on this Mac; with `MATRIX_GPU_LIMIT_MB=8192` it prints `env` and 8589934592. Configure the stock roster via `cofiswarm-desktop` (roster backed up) and expect the same `[Budget] GPU limit 28.1 GB (metal)` and `pool vram` lines as before the refactor.
- [ ] **Step 4: Write the failing Node tests** in `models-fit.test.mjs`:
  - `fitEstimate counts each distinct model once plus overhead`: two agents sharing a 4 GB catalogue model and one 2 GB model give `needBytes = 6 GB + 2 × 0.5 GiB`.
  - `fitEstimate uses the file size when present`.
  - `fitEstimate ignores gpu_layers 0 and, on Linux, device-none pins`; `fitEstimate counts device-none on a Mac`.
  - `fitEstimate flags partial offload`.
  - `fitEstimate lists uncatalogued missing files as unknown`.
  - `models refuses a Mac roster over the limit`: `runModels` with a stub budget `{gpuBytes: 1 GiB, sharesHostRam: true}` exits 1 with the exact Mac copy and doesn't spawn the downloader. `--anyway` downloads (local HTTP server as in Task 3).
  - `models warns but downloads on Linux over the limit`.
  - `fit check skipped without binary`: `readGpuBudget` on a root without `dist/bin/proxy` returns `{error}`, and `models` continues to the download.
  - `readGpuBudget` gets its budget through a `ctx.readBudget` hook in the command tests, so no test needs the real proxy.
- [ ] **Step 5:** Run and expect FAIL. Implement `models-fit.mjs` and wire it into `runModels` after the missing-file plan and before the downloader, on both the no-argument path and `--defaults`. `--list`, `--model`, `--all` and `--tag` skip it. Run `node --test ccc_test/launcher/*.test.mjs` and expect PASS.
- [ ] **Step 6:** Check by hand: `MATRIX_GPU_LIMIT_MB=8192 node ccc_scripts/bin/cofiswarm-desktop.mjs models` prints the Mac refusal with exit 1, and without the override prints `fits — about …`.
- [ ] **Step 7:** Commit in two parts (C++, then Node): "Print the GPU budget from the proxy; honour MATRIX_GPU_LIMIT_MB on Linux" and "Check the roster fits the GPU before downloading models".

### Task 5: Startup check in the launcher

**Files:**
- Modify: `ccc_scripts/bin/cofiswarm-desktop.mjs`: after the run roster is staged (current lines 95–101), call `startupModelLine(runConfig, catalogPath)` and `console.warn` the result when it is not null. It never exits.

**Interfaces:**
- Consumes: `startupModelLine` (Task 2). The startup line does not run the fit check; configure already refuses what can't fit.

- [ ] **Step 1:** Add the call.
- [ ] **Step 2:** Verify by hand on this Mac, where the Qwen-Coder Q5 file is missing. Run `node ccc_scripts/bin/cofiswarm-desktop.mjs` with the stack down, and expect exactly one `models:` line naming `1 of 4 roster model files missing (4 agents affected)` before the UI line. Press Ctrl-C and expect a clean shutdown.
- [ ] **Step 3:** Verify the error path: `MATRIX_MODEL_CATALOG=/nonexistent node ccc_scripts/bin/cofiswarm-desktop.mjs` prints `cannot check roster models:` and the stack still comes up (`curl -s 127.0.0.1:3002/api/health` → `ok`). Ctrl-C.
- [ ] **Step 4:** Run `wc -l ccc_scripts/bin/cofiswarm-desktop.mjs` and expect fewer than 300 lines.
- [ ] **Step 5:** Commit the launcher: "Name missing roster models at launcher startup".

### Task 6: Docs and the end-to-end install check

**Files:**
- Modify: `docs/install-npm-macos.md`: step 4 "Models", the step 5 options table, and troubleshooting rows "Model file not found" and "Agent fails to start"
- Modify: `ccc_scripts/dist-INSTALL.md`: add a short "Models" section
- Modify: `INSTALL.md` (Path A step 5 mention) and `README.md` CLI table, one line each
- Modify: `ccc_code/cpp/CLAUDE.md` Memory budget: `MATRIX_GPU_LIMIT_MB` on Linux, `--print-gpu-budget`

- [ ] **Step 1:** Rewrite step 4 of the guide.
  - `cofiswarm-desktop models` fetches what the roster needs, and gives the size of the stock set (17.7 GB).
  - Also cover `--list`, `--defaults` (65.8 GB), and `--model ID`.
  - Downloads come from huggingface.co. `MODELS_HF_BASE` overrides that, and `MATRIX_MODEL_DIR` sets the destination.
  - The startup line looks like this, with an example.
  - Remove "From a checkout" for models. `llama-server` stays as it is.
  - The fit check: what it prints, `--anyway`, and that Linux only warns.
- [ ] **Step 2:** Rebuild and run the end-to-end check, with the stack down.
  - Commit, run `bash ccc_scripts/build-dist.sh`, then `npm pack --pack-destination <scratchpad>`, then `npm i -g --prefix <scratchpad>/npm-prefix <tgz>`.
  - Run `<prefix>/bin/cofiswarm-desktop models --list` (exit 0) and `<prefix>/bin/cofiswarm-desktop models` with `MATRIX_MODEL_DIR=<scratchpad>/models-e2e` and `--model llama3.2-1b` (0.81 GB). Expect the file present and exit 0.
  - Then launch the installed CLI and check the startup line.
  - Remove the scratch prefix and models by their literal paths.
- [ ] **Step 3:** Commit the docs: "Document `cofiswarm-desktop models` in the npm guide".
