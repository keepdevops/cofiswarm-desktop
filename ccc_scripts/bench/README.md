# `bench` — benchmark harness

Three independent targets, kept separate so a number can always be attributed to
one layer.

```bash
cd ccc_scripts
python3 -m bench engine --engine llama      # one llama-server, direct
python3 -m bench engine --engine vllm       # one vLLM server, direct
python3 -m bench modes                      # coordinator dispatch modes
```

| target | what it measures | what it bypasses |
|---|---|---|
| `engine llama` | decode tok/s, TTFT, prefill rate, concurrency curve for one GGUF on one port | coordinator, proxy, roster |
| `engine vllm` | same, plus `/metrics` deltas and a wider concurrency sweep | coordinator, proxy, roster |
| `modes` | `flat` / `pipeline` / `cascade` / `router` end to end | nothing — this is the full path |

Mixing the layers produces a number that explains nothing, which is why they are
three subcommands and not one.

## Air-gapped by construction

This runs on a machine with no network:

- **stdlib only.** Nothing to `pip install`, so no package index is contacted.
- **`netio` is the only module that opens a socket**, and every connection goes
  through `_check_loopback`. A host resolving to anything but a loopback address
  raises `NonLoopbackError` *before* `connect()`. Unresolvable names are refused
  too — unresolvable is not assumed safe. There is no override flag, deliberately.
- **No model is ever resolved by name.** Ports and local weight paths come out of
  the running stack's active config (`MATRIX_ACTIVE_CONFIG`, else `activeConfig`
  in `DATA/config/stack-defaults.json`); the model id is whatever the running
  server reports. Nothing
  here can trigger a HuggingFace fetch.
- **No telemetry, no upload.** Output goes to stdout and to `--out` if you pass it.

To keep the *vLLM server* offline as well, export `engines.vllm.OFFLINE_ENV`
(`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `VLLM_NO_USAGE_STATS=1`,
`DO_NOT_TRACK=1`) before launching it, and point it at a local directory of
safetensors. `proxy_validate_vllm.cpp` already rejects a bare HF id and a `.gguf`
path.

## Two things that make the numbers honest

**Targets are server groups, not agents.** Several agents share a `server_group`,
hence a port and a loaded model. Benchmarking per agent would measure the same
llama-server four times and report it as four results.

**`modes` pins one roster across all four modes.** The modes do *not* ship with
the same roster — `flat` is often configured down to a couple of agents while the
others fall through to the full one. Comparing them as-configured compares roster
sizes and calls it a comparison of topologies. The pin is a write to live
coordinator state; `snapshot()` captures the prior rosters and active mode and
`restore()` runs in a `finally`, so an interrupted run does not leave the stack
rewritten.

## CPU-pinned groups

An agent with `--device none` in `extra_args` pins its whole server group to CPU.
At ~5 tok/s a 14B CPU group takes ~10 minutes to walk the workload set and would
dominate every mode's wall clock, so both subcommands **skip CPU-pinned groups by
default** and log the skip explicitly. `--include-cpu` opts back in, and
`--engine llama-cpu` benchmarks only those groups (`llama-gpu`, only the others).

**On macOS the pin does not hold.** The proxy's memory budget lifts it from llama
groups when it spawns them (unified memory: it frees nothing, it only runs
slower), so they run on the GPU and are benchmarked like any other. The configs
keep the flag, so `targets.cpu_pinned` mirrors the proxy's rule;
`MATRIX_MEMORY_BUDGET=off` keeps the pin, on the proxy and here.

## Flags

Shared: `--config PATH` (default: the active config; the source `swarm-config.json`
has no engine ports), `--reps N` (default 3), `--out results.jsonl`, `-v`.
They go *after* the subcommand.

`engine`: `--engine llama|llama-gpu|llama-cpu|vllm`, `--port N` (repeatable), `--concurrency 1,4,8`,
`--include-cpu`, `--no-warmup`.

`modes`: `--mode NAME` (repeatable), `--coordinator-port N`, `--include-cpu`,
`--no-warmup`.

Every run discards a warmup request per target — the first request pays KV-cache
allocation and slot setup, which would otherwise land entirely on rep 1 and skew
the median of a 3-rep run.

