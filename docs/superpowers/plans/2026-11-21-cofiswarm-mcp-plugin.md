# Cofiswarm MCP Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An optional, self-contained MCP server at `COMPUTE/plugins/cofiswarm_mcp/` that lets an MCP client (Claude Code, Cursor) list models, read engine health and dispatch prompts to the local swarm, by calling the existing proxy HTTP API.

**Architecture:** A stdio MCP server, built on FastMCP, with its own presentation/compute/data split. *Data* is `StackClient`, an aiohttp client for the proxy on `127.0.0.1:3002`. It is the only thing that talks to the network, and it is injected everywhere. The proxy forwards unknown routes to the coordinator (`proxy_routes_system.cpp:126`), so one base URL covers both. *Compute* holds input schemas, HTTP-to-tool error mapping and the write gate. *Presentation* only registers tools and resources. Core code never imports the plugin; the plugin never imports `orchestration`. Only `ccc_scripts/brewctl_mcp.py` connects them.

**Tech Stack:** Python 3.11 (`vllm-env`), `mcp==1.30.0` (FastMCP, `mcp.server.fastmcp`), `aiohttp==3.14.5` and `pydantic==2.13.4` (already core deps, same pins), pytest.

**Spec:** the design agreed in the 2026-11-21 session (Option A, plugin form, decisions 1 and 2), restated here:
- Location `COMPUTE/plugins/cofiswarm_mcp/`; **not** shipped in the npm package or `dist/`; no Claude Code plugin wrapper yet.
- stdio transport only; no new network listener.
- Read-only by default; write tools exist only when `MATRIX_MCP_ALLOW_WRITE=1`.
- No RAG file-ingest tool (`--no-index` is a privacy control).
- Goes through the proxy, so the existing 400/409/422 gates, ownership-gated reaping and origin rule all still apply.

## Global Constraints

- Files 250–300 LOC max; split before exceeding.
- Every `except` logs (`logger.error`/`logger.exception`); no bare `pass`, no silent fallbacks.
- Pydantic validation on every tool input and on every proxy JSON reply the plugin interprets.
- **stdout belongs to the MCP protocol.** All logging goes to stderr; nothing in the plugin or `brewctl mcp` may `print()` to stdout.
- Compute-layer rules apply (the code is under `COMPUTE/`): no `open()`, `json.load/dump`, `read_text/write_text`, no store paths, no `UI` imports. `npm run lint:layers` must pass.
- Env vars keep the `MATRIX_*` prefix; customer-facing names say "cofiswarm". No Go-lineage references, no ZMQ.
- `mcp` and the plugin's deps go in the plugin's own `requirements.txt` only, never in `COMPUTE/orchestration/requirements.txt` or `environment*.yml`.
- `ccc_scripts/xxxxx/stage-dist.sh` copies only `COMPUTE/orchestration` and `COMPUTE/backends` (lines 41–42). Keep it that way.
- Tests live only in `TESTS/` (gitignored), run via `TESTS/run.sh compute` / `tooling`. Never `git add -f` them.
- Commit only when the user asks; no Claude attribution trailers in this repo.

## Review Focus

1. **Stack down**: the proxy isn't listening. Every tool should return a clear "Cofiswarm proxy not reachable at http://127.0.0.1:3002 — start it with `brewctl up`" error, not a traceback or a hang (Task 1 connect timeout, Task 2 mapping).
2. **Stray stdout**: a `print`, a library banner or `brewctl_preflight`'s stdout message would corrupt the stdio stream, and the client would show "connection closed". Task 6/7 tests assert stdout is empty apart from protocol frames.
3. **Configure while another configure is running**: the proxy answers 409. The tool should say "a configure is already in progress", not "HTTP 409" (Task 2).
4. **Dispatch that never finishes**: an engine wedges mid-stream. `dispatch` must stop at `timeout_s` and return what it collected so far, marked `timed_out: true` (Task 5).
5. **Write tool called without the flag**: the tool must not be listed at all, so a model can't try it and get a confusing error (Task 4).

---

## File Structure

```
COMPUTE/plugins/cofiswarm_mcp/
  pyproject.toml              # name cofiswarm-mcp, console script cofiswarm-mcp = cofiswarm_mcp.__main__:main
  requirements.txt            # mcp==1.30.0, aiohttp==3.14.5, pydantic==2.13.4
  README.md                   # install, register with Claude Code, tool list, write flag
  cofiswarm_mcp/
    __init__.py
    __main__.py               # entry: args, logging→stderr, build StackClient, build_server, run stdio
    server.py                 # build_server(client, allow_write) -> FastMCP
    data/__init__.py
    data/stack_client.py      # StackClient, StackHttpError, StackUnreachable, SseEvent
    compute/__init__.py
    compute/schemas.py        # Pydantic tool inputs + reply models
    compute/errors.py         # to_tool_error()
    compute/write_gate.py     # writes_allowed()
    compute/dispatch_collect.py  # collect_stream()
    presentation/__init__.py
    presentation/tools_read.py   # register_read_tools()
    presentation/tools_write.py  # register_write_tools()
    presentation/tools_dispatch.py # register_dispatch_tool()
    presentation/resources.py    # register_resources()
ccc_scripts/brewctl_mcp.py    # run_mcp(): resolve port, check deps, exec the plugin
ccc_scripts/brewctl_args.py   # modify: add `mcp` subcommand
ccc_scripts/brewctl           # modify: dispatch `mcp`
TESTS/_layer_guard.py         # modify: plugin root + package for the compute layer
TESTS/compute/python/mcp/     # _fake_proxy.py + test_*.py
TESTS/tooling/test_brewctl_mcp.py
```

---

### Task 1: Plugin scaffold, `StackClient` and the fake proxy

**Files:**
- Create: `pyproject.toml`, `requirements.txt`, `cofiswarm_mcp/__init__.py`, `cofiswarm_mcp/data/__init__.py`, `cofiswarm_mcp/data/stack_client.py`
- Modify: `TESTS/_layer_guard.py`: add `os.path.join(REPO, "COMPUTE", "plugins", "cofiswarm_mcp")` to `ROOTS["compute"]` and `"cofiswarm_mcp"` to `PACKAGES["compute"]`, so data tests can't import it
- Test: `TESTS/compute/python/mcp/_fake_proxy.py`, `TESTS/compute/python/mcp/test_stack_client.py`

**Interfaces:**
- Produces:
  - `class StackUnreachable(RuntimeError)` with `.base_url: str`
  - `class StackHttpError(RuntimeError)` with `.status: int`, `.path: str`, `.detail: str` (the body's `error` field if it's JSON, else the first 500 chars of the text)
  - `@dataclass(frozen=True) class SseEvent: event: str; data: dict | None; raw: str` (`data` is None when the payload isn't JSON, e.g. `[DONE]`)
  - `class StackClient(base_url: str, *, connect_timeout_s: float = 3.0, session: aiohttp.ClientSession | None = None)`
    - `async get_json(path: str, params: dict[str, str] | None = None) -> Any`
    - `async post_json(path: str, body: dict) -> Any`
    - `stream_sse(path: str, body: dict) -> AsyncIterator[SseEvent]` (async generator)
    - `async close() -> None`
  - Test fixture `fake_proxy` (in `_fake_proxy.py`, imported by a `conftest.py` in the same dir): an `aiohttp.test_utils.TestServer` whose routes are set per test via `fake_proxy.route(method, path, handler)`. It yields `(base_url, fake)`. `fake.requests` records `(method, path, json_body)`.

- [ ] **Step 1: Write the failing tests** in `test_stack_client.py`:
  - `test_get_json_returns_body`: fake `GET /api/models` → `{"models": []}`; `await client.get_json("/api/models") == {"models": []}`.
  - `test_http_error_carries_status_and_detail`: fake `POST /api/configure` → 409 `{"error": "configure in progress"}`; `pytest.raises(StackHttpError)` with `.status == 409`, `.detail == "configure in progress"`.
  - `test_unreachable_raises_stack_unreachable`: `StackClient("http://127.0.0.1:1")`; `get_json` raises `StackUnreachable` within 5 s.
  - `test_stream_sse_parses_events`: fake returns `event: token\ndata: {"agent":"a","delta":"hi"}\n\nevent: done\ndata: [DONE]\n\n`; the events collected are `[SseEvent("token", {"agent":"a","delta":"hi"}, ...), SseEvent("done", None, "[DONE]")]`.
  - `test_requests_send_no_origin_header`: the fake records headers; `"Origin" not in` them (the origin gate passes requests without `Origin`).
- [ ] **Step 2: Run** `pip install -r COMPUTE/plugins/cofiswarm_mcp/requirements.txt`, then `python -m pytest -q -p no:cacheprovider TESTS/compute/python/mcp/test_stack_client.py`. Expected: FAIL, `ModuleNotFoundError: cofiswarm_mcp`.
- [ ] **Step 3: Implement** `stack_client.py`. Use `aiohttp.ClientTimeout(sock_connect=connect_timeout_s, total=None)`, so a long stream isn't cut while a dead port still fails fast. Map `aiohttp.ClientConnectorError` to `StackUnreachable`, logging first. Parse SSE by buffering lines and splitting on blank lines. Log each failure path once with `logger.error`.
- [ ] **Step 4: Run** the same command. Expected: 5 passed.
- [ ] **Step 5: Run** `npm run lint:layers`. Expected: no violations.

---

### Task 2: Compute: schemas, error mapping, write gate

**Files:**
- Create: `cofiswarm_mcp/compute/__init__.py`, `compute/schemas.py`, `compute/errors.py`, `compute/write_gate.py`
- Test: `TESTS/compute/python/mcp/test_compute.py`

**Interfaces:**
- Consumes: `StackHttpError`, `StackUnreachable` (Task 1).
- Produces:
  - `schemas.DispatchInput(BaseModel)`: `prompt: str` (`min_length=1`, stripped), `session_id: str | None = None`, `use_rag: bool = False`, `timeout_s: float = Field(600, gt=0, le=3600)`. `model_config = ConfigDict(extra="forbid")`.
  - `schemas.ConfigureInput(BaseModel)`: `config: dict[str, Any]` (forwarded as-is, since the proxy validates the roster), `extra="forbid"`.
  - `schemas.SetModeInput(BaseModel)`: `mode: str` (`min_length=1`).
  - `schemas.LogsInput(BaseModel)`: `port: int | None = Field(None, ge=1, le=65535)`.
  - `errors.to_tool_error(exc: Exception, *, action: str) -> ToolError` (`mcp.server.fastmcp.exceptions.ToolError`). It always logs.
  - `write_gate.writes_allowed(env: Mapping[str, str]) -> bool`: True only when `env.get("MATRIX_MCP_ALLOW_WRITE") == "1"`.

- [ ] **Step 1: Write the failing tests:**
  - `test_unreachable_message`: `str(to_tool_error(StackUnreachable("http://127.0.0.1:3002"), action="list models"))` contains `"not reachable at http://127.0.0.1:3002"` and `"brewctl up"`.
  - `test_409_message`: `StackHttpError(409, "/api/configure", "x")` → message contains `"already in progress"`.
  - `test_422_message_keeps_detail`: `StackHttpError(422, "/api/configure", "GPU memory: 30 GB > 24 GB")` → contains `"rejected"` and the detail verbatim.
  - `test_400_message_keeps_detail`: contains `"invalid request"` and the detail.
  - `test_other_status`: 500 → contains `"HTTP 500"` and the path.
  - `test_unexpected_exception_logged`: `ValueError("boom")` → message contains `"boom"`, and `caplog` has an ERROR record.
  - `test_dispatch_input_rejects_blank_and_extra`: `DispatchInput(prompt="  ")` and `DispatchInput(prompt="x", bogus=1)` both raise `ValidationError`.
  - `test_writes_allowed`: `{"MATRIX_MCP_ALLOW_WRITE": "1"}` → True; `"true"`, `"0"`, `""` and missing → False.
- [ ] **Step 2: Run** `python -m pytest -q -p no:cacheprovider TESTS/compute/python/mcp/test_compute.py`. Expected: FAIL on import.
- [ ] **Step 3: Implement** the three modules to the signatures above.
- [ ] **Step 4: Run** the same command. Expected: 8 passed.

---

### Task 3: Read-only tools, resources and `build_server`

**Files:**
- Create: `cofiswarm_mcp/server.py`, `presentation/__init__.py`, `presentation/tools_read.py`, `presentation/resources.py`
- Test: `TESTS/compute/python/mcp/test_tools_read.py`

**Interfaces:**
- Consumes: `StackClient` (Task 1), `to_tool_error`, `LogsInput` (Task 2).
- Produces:
  - `register_read_tools(mcp: FastMCP, client: StackClient) -> None` registers these tools, all with `annotations=ToolAnnotations(readOnlyHint=True)`:

    | Tool | Proxy call |
    |---|---|
    | `list_models` | `GET /api/models` |
    | `get_roster` | `GET /api/swarm-config` |
    | `configure_status` | `GET /api/configure/status` |
    | `plan_configure(config)` | `POST /api/configure/plan` (a dry run: spawns nothing) |
    | `engine_health` | `GET /api/health/agents` |
    | `swarm_status` | `GET /api/swarm/status` |
    | `memory` | `GET /api/memory` |
    | `pressure` | `GET /api/pressure` |
    | `kv_slots` | `GET /api/kv/slots` |
    | `list_modes` | `GET /api/modes` + `GET /api/modes/active` → `{"modes": …, "active": …}` |
    | `get_logs(port=None)` | `GET /api/logs` (`?port=` when given) |

    Each wraps its call in `try/except Exception as exc: raise to_tool_error(exc, action=...)`.
  - `register_resources(mcp, client)`: `cofiswarm://models` → `/api/models`; `cofiswarm://roster` → `/api/swarm-config`.
  - `build_server(client: StackClient, *, allow_write: bool) -> FastMCP` (name `"cofiswarm"`). It calls `register_read_tools`, `register_resources` and `register_dispatch_tool` (Task 5, stubbed until then), plus `register_write_tools` only when `allow_write`.

- [ ] **Step 1: Write the failing tests.** Drive the server in-process with `mcp.shared.memory.create_connected_server_and_client_session(server._mcp_server)`:
  - `test_read_tools_listed`: with `allow_write=False`, the tool names equal exactly the 11 above plus `dispatch`.
  - `test_list_models_passthrough`: fake `/api/models` → `{"models":[{"name":"q"}]}`; the tool result's JSON text equals it.
  - `test_list_modes_merges`: the fake answers both routes; the result has `modes` and `active`.
  - `test_get_logs_port_param`: `get_logs(port=8081)` → the fake saw `GET /api/logs?port=8081`.
  - `test_proxy_down_is_tool_error`: client pointed at `http://127.0.0.1:1`; `list_models` result has `isError=True` and text containing `"brewctl up"`.
  - `test_plan_configure_never_hits_configure`: after `plan_configure`, the fake recorded `/api/configure/plan` and no `/api/configure`.
  - `test_resource_models`: `read_resource("cofiswarm://models")` returns the fake's body.
- [ ] **Step 2: Run** `python -m pytest -q -p no:cacheprovider TESTS/compute/python/mcp/test_tools_read.py`. Expected: FAIL on import.
- [ ] **Step 3: Implement** `tools_read.py`, `resources.py` and `server.py`. If `tools_read.py` passes 250 LOC, split it into `tools_models.py` / `tools_engines.py`.
- [ ] **Step 4: Run** the same command. Expected: 7 passed.

---

### Task 4: Write tools behind the gate

**Files:**
- Create: `presentation/tools_write.py`
- Modify: `server.py` (already calls it when `allow_write`)
- Test: `TESTS/compute/python/mcp/test_tools_write.py`

**Interfaces:**
- Consumes: `ConfigureInput`, `SetModeInput`, `to_tool_error` (Task 2), `build_server` (Task 3).
- Produces: `register_write_tools(mcp: FastMCP, client: StackClient) -> None`, registering:

  | Tool | Proxy call | Annotations |
  |---|---|---|
  | `configure(config)` | `POST /api/configure` | `destructiveHint=True` (it respawns engines) |
  | `autotune(config)` | `POST /api/configure/autotune` | `destructiveHint=True` |
  | `set_mode(mode)` | `POST /api/modes/active` `{"mode": mode}` | `destructiveHint=False`, `idempotentHint=True` |
  | `clear_cache` | `POST /api/clear-cache` | `destructiveHint=True` |
  | `shutdown_swarm` | `POST /api/shutdown-swarm` | `destructiveHint=True` |

- [ ] **Step 1: Write the failing tests:**
  - `test_write_tools_hidden_by_default`: with `allow_write=False`, none of the 5 names are listed.
  - `test_write_tools_listed_when_allowed`: with `allow_write=True`, all 5 are listed, and `configure` has `destructiveHint is True`.
  - `test_configure_409_message`: the fake answers 409; the result is `isError` with text containing `"already in progress"`.
  - `test_configure_422_keeps_reason`: the fake answers 422 `{"error":"GPU memory: …"}`; the text contains `"GPU memory"`.
  - `test_set_mode_body`: the fake recorded `{"mode": "cascade"}`.
- [ ] **Step 2: Run** `python -m pytest -q -p no:cacheprovider TESTS/compute/python/mcp/test_tools_write.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `tools_write.py`.
- [ ] **Step 4: Run** the same command. Expected: 5 passed.

---

### Task 5: `dispatch`: stream a prompt through the active mode

**Files:**
- Create: `compute/dispatch_collect.py`, `presentation/tools_dispatch.py`
- Test: `TESTS/compute/python/mcp/test_dispatch.py`

**Interfaces:**
- Consumes: `StackClient.stream_sse`, `SseEvent` (Task 1), `DispatchInput`, `to_tool_error` (Task 2).
- Produces:
  - `async collect_stream(events: AsyncIterator[SseEvent], *, timeout_s: float, on_progress: Callable[[int, str], Awaitable[None]] | None = None) -> DispatchResult`
  - `schemas.DispatchResult(BaseModel)`: `outputs: dict[str, str]` (agent → concatenated `delta`s), `errors: dict[str, str]` (agent → `error`), `session_id: str | None` (from the `session` event), `agents_done: int`, `timed_out: bool`. Add it to `schemas.py`.
  - `register_dispatch_tool(mcp, client)`: tool `dispatch(prompt, session_id=None, use_rag=False, timeout_s=600)`. It validates through `DispatchInput`, then calls `POST /api/architect/stream` with body `{"prompt", "session_id"?, "use_rag"}` (field names from `coordinator_routes_architect_stream_parse.h`). It sends `ctx.report_progress(agents_done)` on each `agent_done` event and returns the `DispatchResult` JSON. Annotations: `readOnlyHint=False`, `destructiveHint=False`. It runs inference and may write history and RAG, but doesn't change the stack, so it isn't write-gated.
- Event handling: `token` → `outputs[agent] += delta`; `error` → `errors[agent] = error`; `session` → `session_id`; `agent_done` → `agents_done += 1`; `done` → stop. Other events (`stage`, `routing`, `rag`, `metrics`, `selected`, `synthesis_start`) are ignored. An event whose `data` lacks `agent` is logged at WARNING and skipped, matching `stream_shown.h`.
- Timeout: wrap the iteration in `asyncio.timeout(timeout_s)`. On expiry, log a WARNING and return the partial result with `timed_out=True`.
- **Engine errors are never outputs**: an `error` event's text goes in `errors`, never in `outputs` (see `EngineError` in `COMPUTE/backends/base.py`).

- [ ] **Step 1: Write the failing tests** (`collect_stream` on a list-backed async iterator; the tool through the fake proxy):
  - `test_collects_tokens_per_agent`: token a "he", token a "llo", token b "x", agent_done ×2, done → `outputs == {"a":"hello","b":"x"}`, `agents_done == 2`, `timed_out is False`.
  - `test_error_not_in_outputs`: `error {"agent":"a","error":"engine 500"}` → `errors == {"a":"engine 500"}`, `"a" not in outputs`.
  - `test_session_id_captured`: `session {"session_id":"s1"}` → `session_id == "s1"`.
  - `test_timeout_returns_partial`: one token, then the iterator sleeps 10 s; `timeout_s=0.2` → `timed_out is True`, `outputs == {"a": "..."}`, returns in under 1 s.
  - `test_event_without_agent_skipped`: `token {"delta":"x"}` → `outputs == {}`, plus a WARNING record.
  - `test_dispatch_tool_posts_body`: the fake streams one agent; the fake recorded `POST /api/architect/stream` with `{"prompt":"hi","use_rag":false}`; the result JSON has `outputs.a`.
  - `test_dispatch_rejects_blank_prompt`: `dispatch(prompt=" ")` → `isError`, and the fake saw no request.
- [ ] **Step 2: Run** `python -m pytest -q -p no:cacheprovider TESTS/compute/python/mcp/test_dispatch.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `dispatch_collect.py` and `tools_dispatch.py`; replace the Task 3 stub.
- [ ] **Step 4: Run** the same command. Expected: 7 passed.

---

### Task 6: Entry point, packaging, README

**Files:**
- Create: `cofiswarm_mcp/__main__.py`, `README.md`
- Test: `TESTS/compute/python/mcp/test_main.py`

**Interfaces:**
- Consumes: `build_server` (Task 3), `writes_allowed` (Task 2), `StackClient` (Task 1).
- Produces: `main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int`.
  - Args: `--proxy-url` (required; no default, because the plugin doesn't repeat stack port numbers; `brewctl mcp` supplies it).
  - `logging.basicConfig(stream=sys.stderr, level=INFO)` runs before anything else.
  - Builds `StackClient(proxy_url)`, then `build_server(client, allow_write=writes_allowed(env or os.environ))`, then `server.run(transport="stdio")`. Closes the client in `finally`.
  - Logs one stderr line at startup: `cofiswarm-mcp: proxy=<url> writes=<on|off>`.
- README: install (`pip install -r COMPUTE/plugins/cofiswarm_mcp/requirements.txt`), register (`claude mcp add cofiswarm -- <repo>/ccc_scripts/brewctl mcp`; add `--allow-write` for write tools), the tool table, and a note that it isn't part of the npm package.

- [ ] **Step 1: Write the failing tests:**
  - `test_missing_proxy_url_exits_2`: `main([])` raises `SystemExit(2)`.
  - `test_stdio_handshake_clean_stdout`: spawn `python -m cofiswarm_mcp --proxy-url http://127.0.0.1:1` with `mcp.client.stdio.stdio_client` (PYTHONPATH = the plugin root); `initialize()` succeeds, and `list_tools()` returns 12 names. This proves no stray stdout broke the stream.
  - `test_startup_line_on_stderr`: the same spawn via `subprocess`, sending an `initialize` frame and closing stdin; stderr contains `writes=off`; every stdout line parses as JSON.
- [ ] **Step 2: Run** `python -m pytest -q -p no:cacheprovider TESTS/compute/python/mcp/test_main.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `__main__.py` and write the `README.md`.
- [ ] **Step 4: Run** the same command. Expected: 3 passed. Then run `TESTS/run.sh compute`: everything passes, including the existing suites.

---

### Task 7: `brewctl mcp` launcher and the dist-exclusion guard

**Files:**
- Create: `ccc_scripts/brewctl_mcp.py`
- Modify: `ccc_scripts/brewctl_args.py` (subcommand `mcp` with `--allow-write`), `ccc_scripts/brewctl` (`if args.cmd == "mcp": return run_mcp(args)`; keep the file under 300 LOC; it's at 256)
- Test: `TESTS/tooling/test_brewctl_mcp.py`

**Interfaces:**
- Consumes: `orchestration.stack_ports.stack_port("MATRIX_PROXY_PORT")`, `REPO`.
- Produces: `run_mcp(args, *, env: Mapping[str, str] | None = None, execv=os.execve) -> int`.
  - `plugin_root = REPO / "COMPUTE/plugins/cofiswarm_mcp"`. If `importlib.util.find_spec("mcp")` is None, log an ERROR to stderr naming `pip install -r <plugin_root>/requirements.txt` and return 1.
  - Builds `proxy_url = f"http://127.0.0.1:{stack_port('MATRIX_PROXY_PORT', env)}"`.
  - Child env: the parent env, plus `PYTHONPATH` prepended with `plugin_root`, plus `MATRIX_MCP_ALLOW_WRITE=1` only if `args.allow_write`. Otherwise the key is removed, so a stray shell export can't enable writes.
  - Calls `execv(sys.executable, [sys.executable, "-m", "cofiswarm_mcp", "--proxy-url", proxy_url], child_env)`.
  - stdout stays clean: `brewctl`'s `logging.basicConfig` already writes to stderr. `require_control_plane()` prints to stdout only when it's about to exit, which is acceptable.

- [ ] **Step 1: Write the failing tests** (inject a fake `execv` that records its arguments):
  - `test_execs_plugin_with_proxy_url`: env `MATRIX_PROXY_PORT=3999` → argv ends with `["-m","cofiswarm_mcp","--proxy-url","http://127.0.0.1:3999"]`; `PYTHONPATH` starts with the plugin root.
  - `test_allow_write_flag_sets_env`: `--allow-write` → child env has `MATRIX_MCP_ALLOW_WRITE == "1"`.
  - `test_no_flag_strips_inherited_write_env`: parent env has `MATRIX_MCP_ALLOW_WRITE=1`, no flag → the key is absent from the child env.
  - `test_missing_mcp_returns_1`: monkeypatch `find_spec` to return None → returns 1, `execv` is never called, stderr contains `requirements.txt`.
  - `test_stage_dist_excludes_plugins`: `"plugins" not in (REPO/"ccc_scripts/xxxxx/stage-dist.sh")` text.
- [ ] **Step 2: Run** `python -m pytest -q -p no:cacheprovider TESTS/tooling/test_brewctl_mcp.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `brewctl_mcp.py` and wire it into `brewctl_args.py` and `brewctl`. Add `brewctl mcp [--allow-write]` to the `brewctl` docstring.
- [ ] **Step 4: Run** the same command. Expected: 5 passed. Then `TESTS/run.sh compute tooling check` and `npm run lint`: all pass.
- [ ] **Step 5: Live check** against a running stack (`brewctl up --no-index`): `claude mcp add cofiswarm -- $PWD/ccc_scripts/brewctl mcp`, then in Claude Code call `list_models`, `engine_health` and `dispatch(prompt="Say hi")`. Each returns real data. `brewctl down`, then `list_models` returns the "not reachable … brewctl up" error.
- [ ] **Step 6: Run `/architecture-audit`** (required after a multi-file change), then commit if the user asks. No attribution trailer. Stage only plugin and `ccc_scripts` files, never `TESTS/`.
