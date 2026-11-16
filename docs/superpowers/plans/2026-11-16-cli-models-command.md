# `cofiswarm-desktop models` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An npm or tarball install of Cofiswarm Desktop can download the models its roster needs, and says at startup which ones are missing, without a source checkout.

**Architecture:** A new `ccc_scripts/bin/models.mjs` compares the roster that will start with the files in `MATRIX_MODEL_DIR` and maps each missing file to its entry in the catalogue. `cofiswarm-desktop models` uses it to pick catalogue ids and then runs the existing `models_hf.sh` downloader, which now ships in the package. The launcher calls the same module at startup and prints one line. The downloader logic is not rewritten; `models_hf.sh` and `model_catalog.py` stay the single source.

**Tech Stack:** Node ≥ 22 ESM, stdlib only (no new npm deps); bash + curl + `python3 -I` (any 3.x, stdlib) for `models_hf.sh`; `node:test` for tests.

**Spec:** The items agreed in conversation on 2026-11-16:
1. a `cofiswarm-desktop models` subcommand with `--list`, shipped with the catalogue and downloader;
2. a startup check printing one line that names the missing roster models and the fetch command;
3. step 4 of `docs/install-npm-macos.md` uses it instead of "from a checkout".

## Decisions made in this plan (confirm when reviewing)

- **No arguments fetches the roster's models, not the catalogue defaults.** The stock roster needs 4 files (17.7 GB). The catalogue's `default: true` llama set is 13 files (65.8 GB). `--defaults` fetches the catalogue default set, and `--model ID`, `--skip ID`, `--all` and `--tag T` pass through to `models_hf.sh` unchanged.
- **The CLI downloads from `https://huggingface.co` by default.** `models_hf.sh` defaults to `https://hf-mirror.com`, a third-party mirror. A shipped product should not send users there without saying so. The CLI sets `MODELS_HF_BASE=https://huggingface.co` unless the user already set it. `models_hf.sh` keeps its own default for checkout users.
- **The catalogue comes from `dist/python/config/model-catalog.json`.** `stage-dist.sh` already copies all of `ccc_config/` there, so it exists in both the npm and the tarball layouts. The CLI passes it as `MATRIX_MODEL_CATALOG`, which `model_catalog.py` already honours.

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

### Task 4: Startup check in the launcher

**Files:**
- Modify: `ccc_scripts/bin/cofiswarm-desktop.mjs`: after the run roster is staged (current lines 95–101), call `startupModelLine(runConfig, catalogPath)` and `console.warn` the result when it is not null. It never exits.

**Interfaces:**
- Consumes: `startupModelLine` (Task 2).

- [ ] **Step 1:** Add the call.
- [ ] **Step 2:** Verify by hand on this Mac, where the Qwen-Coder Q5 file is missing. Run `node ccc_scripts/bin/cofiswarm-desktop.mjs` with the stack down, and expect exactly one `models:` line naming `1 of 4 roster model files missing (4 agents affected)` before the UI line. Press Ctrl-C and expect a clean shutdown.
- [ ] **Step 3:** Verify the error path: `MATRIX_MODEL_CATALOG=/nonexistent node ccc_scripts/bin/cofiswarm-desktop.mjs` prints `cannot check roster models:` and the stack still comes up (`curl -s 127.0.0.1:3002/api/health` → `ok`). Ctrl-C.
- [ ] **Step 4:** Run `wc -l ccc_scripts/bin/cofiswarm-desktop.mjs` and expect fewer than 300 lines.
- [ ] **Step 5:** Commit the launcher: "Name missing roster models at launcher startup".

### Task 5: Docs and the end-to-end install check

**Files:**
- Modify: `docs/install-npm-macos.md`: step 4 "Models", the step 5 options table, and troubleshooting rows "Model file not found" and "Agent fails to start"
- Modify: `ccc_scripts/dist-INSTALL.md`: add a short "Models" section
- Modify: `INSTALL.md` (Path A step 5 mention) and `README.md` CLI table, one line each

- [ ] **Step 1:** Rewrite step 4 of the guide.
  - `cofiswarm-desktop models` fetches what the roster needs, and gives the size of the stock set (17.7 GB).
  - Also cover `--list`, `--defaults` (65.8 GB), and `--model ID`.
  - Downloads come from huggingface.co. `MODELS_HF_BASE` overrides that, and `MATRIX_MODEL_DIR` sets the destination.
  - The startup line looks like this, with an example.
  - Remove "From a checkout" for models. `llama-server` stays as it is.
- [ ] **Step 2:** Rebuild and run the end-to-end check, with the stack down.
  - Commit, run `bash ccc_scripts/build-dist.sh`, then `npm pack --pack-destination <scratchpad>`, then `npm i -g --prefix <scratchpad>/npm-prefix <tgz>`.
  - Run `<prefix>/bin/cofiswarm-desktop models --list` (exit 0) and `<prefix>/bin/cofiswarm-desktop models` with `MATRIX_MODEL_DIR=<scratchpad>/models-e2e` and `--model llama3.2-1b` (0.81 GB). Expect the file present and exit 0.
  - Then launch the installed CLI and check the startup line.
  - Remove the scratch prefix and models by their literal paths.
- [ ] **Step 3:** Commit the docs: "Document `cofiswarm-desktop models` in the npm guide".
