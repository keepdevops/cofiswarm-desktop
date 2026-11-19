# Roster profiles

No profiles are shipped. The stack runs the stock roster in `DATA/config/agents/`,
and the proxy sizes it to the machine at `/api/configure` (memory budget from
`GET /api/memory`), so there is no per-machine roster to pick.

A profile is an alternative placement of the same agents — which model, engine,
port and context each one runs on — for when you want something other than the
stock placement on a given box (for example, every agent on one vLLM server).

## Making one

Create `DATA/config/rosters/<name>/` and add a file **only for each agent you
place differently**, named like the stock file (`architect.json`, …). It holds
**placement fields only** and replaces that agent's stock placement as a whole:

```json
{
  "backend": "vllm",
  "engine": "vllm",
  "model": "${MATRIX_MODEL_DIR}/vllm/Qwen2.5-Coder-7B-Instruct-AWQ",
  "port": 8100,
  "server_group": "vllm7b",
  "context": 16384
}
```

Leave `gpu_mem_util` out of vLLM agents. The proxy then sizes each vLLM server's
GPU share and `--max-model-len` from the card and the model (Linux; see
`COMPUTE/cpp/CLAUDE.md`, Memory budget). An explicit `gpu_mem_util` pins the
share and turns that sizing off for the server.

Identity fields (`name`, `system_prompt`, `system_prompt_file`, `description`, `tags`, `max_tokens`, …)
live only in `DATA/config/agents/`; restating one, or naming an agent that is not
there, is a hard error (`swarm_profiles.roster_agents()`).

```bash
python3 ccc_scripts/build_swarm_config.py --profile <name>             # build + validate only
python3 ccc_scripts/build_swarm_config.py --profile <name> --activate  # write swarm-config.json
./ccc_scripts/cofiswarm-2-launch.sh --profile <name>
```

A profile's engine is derived from its agents. `--engine X` picks the profile
recorded for X on this machine, else the only profile using X, and errors when
none or several do. Markers written by `--set-default` / `--engine` are
per-machine and gitignored.
