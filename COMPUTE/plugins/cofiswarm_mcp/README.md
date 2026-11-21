# cofiswarm-mcp: an optional MCP server for Cofiswarm Desktop

Lets an MCP client (Claude Code, Cursor, and others) inspect the local stack's models and
engines and dispatch prompts to the swarm. It is a **plugin**: nothing in Cofiswarm Desktop
imports it, it isn't part of the npm package or `dist/`, and removing this folder breaks
nothing.

## How it works

- **stdio only.** The client starts the server as a child process. No port is opened.
- **Proxy only.** Every tool calls the proxy's HTTP API (`127.0.0.1:3002` by default), and the
  proxy forwards coordinator routes. So the proxy's own checks still decide: `409` while
  another configure runs, `422` when a roster doesn't fit memory, `400` for a bad backend.
  Engine kills stay ownership-gated.
- **Read-only by default.** Write tools are only registered with `--allow-write`
  (`MATRIX_MCP_ALLOW_WRITE=1`), so a client that may not use them never sees them.
- **No file ingest.** RAG is fed only by live agent output, as `--no-index` intends.

Layout: `data/` (the proxy client), `compute/` (input schemas, error messages, write gate,
stream collection), `presentation/` (tool and resource registration).

## Install

In the control-plane env:

```sh
conda activate vllm-env
pip install -r COMPUTE/plugins/cofiswarm_mcp/requirements.txt
```

## Register with Claude Code

```sh
claude mcp add cofiswarm -- "$PWD/ccc_scripts/brewctl" mcp                # read-only
claude mcp add cofiswarm -- "$PWD/ccc_scripts/brewctl" mcp --allow-write  # + write tools
```

`brewctl mcp` resolves the proxy port (`MATRIX_PROXY_PORT`, default from
`DATA/config/stack-defaults.json`) and starts `python -m cofiswarm_mcp --proxy-url …`. The stack
does not need to be up when you register; each tool reports "proxy not reachable … `brewctl up`"
until it is.

## Tools

| Tool | Proxy route | Kind |
|---|---|---|
| `list_models` | `GET /api/models` | read |
| `get_roster` | `GET /api/swarm-config` | read |
| `configure_status` | `GET /api/configure/status` | read |
| `plan_configure(config)` | `POST /api/configure/plan` | read (dry run) |
| `engine_health` | `GET /api/health/agents` | read |
| `swarm_status` | `GET /api/swarm/status` | read |
| `memory` | `GET /api/memory` | read |
| `pressure` | `GET /api/pressure` | read |
| `kv_slots` | `GET /api/kv/slots` | read |
| `list_modes` | `GET /api/modes`, `/api/modes/active` | read |
| `get_logs(ports)` | `GET /api/logs?ports=…` | read |
| `dispatch(prompt, session_id?, use_rag?, timeout_s?)` | `POST /api/architect/stream` | runs inference |
| `configure(config)` | `POST /api/configure` | write, destructive |
| `set_mode(mode)` | `POST /api/modes/active` | write |
| `clear_cache` | `POST /api/clear-cache` | write, destructive |
| `shutdown_swarm` | `POST /api/shutdown-swarm` | write, destructive |

Resources: `cofiswarm://models`, `cofiswarm://roster`.

Every tool returns one JSON object. When the proxy answers with a JSON array (e.g.
`list_models`), the plugin wraps it as `{"items": [...]}`, so the client gets a single block
instead of one block per element.

`dispatch` returns `{outputs, errors, session_id, agents_done, timed_out, completed}`.
- Engine failures reported as `error` events go in `errors`, never in `outputs`. Some engine
  refusals reach the stream as ordinary text, and those can't be told apart.
- Failures of the stream itself go in `errors._stream`: coordinator offline, a refusal such as
  429, a dropped connection, or a stream that ended without `done`. If nothing was produced,
  the tool returns an error instead.
- `completed` is true only when the run finished.
- Passing `session_id` continues that session, and the plugin sends `followup: true`.
- Past `timeout_s` the stream is closed. This stops the run, and the partial output comes back
  with `timed_out: true`.

Non-stream calls give up after 30 s ("did not answer … within 30 s").

`autotune` will be added once `POST /api/configure/autotune` is on `main-1`.

## Tests

Local only, in `TESTS/compute/python/mcp_plugin/` (run with `TESTS/run.sh compute`). They skip
with the install line as the reason when `mcp` isn't installed.
