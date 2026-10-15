# Post-migration Sprint 60 — observer + ZMQ conversion

> **Removed 2026-10-14.** The ZMQ bus, `zmq-bridge`, `observer` and `zmq_broker`
> described here were taken out of Cofiswarm Desktop; streaming is HTTP/SSE only.
> This page is history.

**After operator handoff (Sprint 59).** Opens a new track: replace the
coordinator's in-process HTTP/SSE token fan-out with a ZeroMQ Subject→Observer
bus. Builds the unbuilt `observer` + `zmq-bridge` components from the original
migration plan (Sprint 11).

## Goal

Each agent run becomes a **Subject** that `PUB`s token frames onto a ZMQ bus;
the SSE gateway, metrics, logging, and the cascade synthesizer all attach as
independent **Observers** (`SUB`) — without the producer knowing they exist.
The `threads.join()` barrier becomes a reducer that counts `agent_done` frames.

```
worker  ──PUB agent.<name>.{token,done,error}──▶  XPUB/XSUB broker  ──SUB──▶  observers
                                                                              ├─ SseGateway (relay → client)
coordinator ──PUSH task──▶ PULL worker                                        ├─ MetricsObserver
gateway    ──SUB agent.* / run.<id>.final──▶ relay                            ├─ LoggerObserver
                                                                              └─ SynthesisReducer (drops join())
```

## The seam (already exists)

`WriteEventFn write_event` is the single decoupling point today — every agent
calls it in `coordinator_routes_architect_stream_modes.cpp`
(`stream_parallel_agents`, frames `token`/`agent_done`/`error`). It currently
enqueues to a `std::deque` drained by one SSE writer thread. The conversion
re-targets `write_event` to publish on a ZMQ `PUB` socket; nothing upstream of
the callback changes.

## Steps

```bash
# 0. prereq — libzmq is NOT installed
brew install zeromq cppzmq
pkg-config --modversion libzmq          # gate: prints a version

# 1. broker + topic schema (new: zmq-bridge)
#    XSUB:5560 (workers PUB in) ↔ XPUB:5561 (observers SUB out)
#    topics: agent.<name>.token | .done | .error · run.<id>.final

# 2. publisher seam — re-target WriteEventFn to PUB (no caller change)
#    coordinator_routes_architect_stream_modes.cpp

# 3. observers (new: observer) — SUB + relay
#    SseGateway · MetricsObserver · LoggerObserver

# 4. SynthesisReducer — count agent_done off the bus, drop threads.join()
#    coordinator_routes_architect_stream_modes.cpp:87

# 5. parity gate
REMOTE_REQUIRE=0 make observer-zmq-parity   # /api/architect over ZMQ == HTTP
```

## Gate (renders `docs/OBSERVER-ZMQ-SIGNOFF.md`)

- `libzmq` resolvable via `pkg-config`; broker up (XSUB:5560 / XPUB:5561).
- A single token frame round-trips worker→broker→logger observer.
- `/api/architect` (flat + cascade) produces **byte-identical** `{agents, final}`
  to the HTTP path for a fixed prompt — parity is the pass condition.
- Cascade synthesis fires off the reducer (no `threads.join()`); per-agent
  deadline still cancels a straggler.

## Source map

| Concern | File |
|---------|------|
| Publisher seam (`write_event` → PUB) | `yyyyy/cpp_core/src/coordinator_routes_architect_stream_modes.cpp` |
| `join()` barrier → reducer | `yyyyy/cpp_core/src/coordinator_routes_architect_stream_modes.cpp:87` |
| SSE writer (becomes SseGateway observer) | `yyyyy/cpp_core/src/coordinator_routes_architect_stream.cpp` |
| Per-agent HTTP stream (unchanged; worker side) | `yyyyy/cpp_core/src/agent_stream_llama.h` |
| Synthesis trigger | `yyyyy/cpp_core/src/synthesis_budget.cpp` |
| Broker + observers (new) | `zmq-bridge/`, `observer/` |

## Status

**Step 0 done (2026-06-22).** Prereqs satisfied: libzmq `4.3.5` + cppzmq
`4.11.0` installed under `/opt/homebrew`; `pkg-config --modversion libzmq`
prints `4.3.5`; a minimal `zmq.hpp` program compiles, links, and runs.

**Step 1 done (2026-06-22).** New `zmq-bridge/` component:
- `include/zmq_topics.h` — shared topic schema (single source of truth):
  `agent.<name>.{token,done,error}` · `run.<id>.final`; 2-frame wire
  `[topic, payload]`; id sanitizer (`.`/space → `_`); endpoint builders.
- `src/broker.cpp` — `zmq_broker`: XSUB:5560 ↔ XPUB:5561 proxy
  (`XPUB_VERBOSE` for late observers), env port override, clean SIGINT/SIGTERM
  shutdown (exit 0).
- `tests/zmq_topics_test.cpp` — `ctest` gate: topic invariants + a single
  token frame round-tripping worker(PUB)→broker→observer(SUB). **Passing.**

**Step 2 done (2026-06-22).** Publisher seam re-targets `WriteEventFn` → PUB
with **no caller change**:
- `yyyyy/cpp_core/src/zmq_event_publisher.{h,cpp}` — owns a PUB socket
  (connect → broker XSUB), maps seam calls to bus frames:
  `token`/`agent_done`/`error` (by `agent` in the JSON) →
  `agent.<name>.{token,done,error}`; agent-less synth events → `run.<id>.<event>`.
  Payload is the seam JSON verbatim (lossless for observer reconstruction).
  Never throws — publish errors are logged, SSE stays source of truth.
- Wiring: one line in `coordinator_routes_architect_stream.cpp` —
  `write_event = tee_to_bus(write_event, run_id)`. Env-guarded by
  `MATRIX_ZMQ_BUS=1`; off → identity wrap (SSE-only). Endpoint via
  `MATRIX_ZMQ_HOST` / `MATRIX_ZMQ_XSUB`.
- Build: `build_cpp_binaries.sh` (both copies) adds the source + libzmq via
  pkg-config + `-I zmq-bridge/include`. Coordinator **builds and links
  libzmq** (verified: `otool -L` shows `libzmq.5.dylib`).
- Gate: `zmq-bridge` `ctest` adds `publisher_seam` — drives the seam with the
  exact modes-file frames, asserts correct topics + byte-identical payloads +
  SSE-base parity. **Passing (2/2).**

**Step 3 done (2026-06-22).** New `observer/` component — SUB + relay:
- `sse_event_for_topic()` added to `zmq_topics.h` (inverse of the publisher
  mapping; single source of truth so gateway/publisher can't drift).
- `ObserverRuntime` (`observer_runtime.*`) — owns the SUB socket, polls the
  bus, fans each `[topic, payload]` frame to every registered observer; clean
  `stop()`; one throwing observer can't starve the others.
- `observers.h` (header-only): **SseGateway** rebuilds byte-identical
  `event:/data:` SSE frames for the parity seam; **MetricsObserver** atomic
  counters; **LoggerObserver** capped one-line log.
- `observer` binary — passive Logger+Metrics bus tap.
- Gate: `ctest observer` — decode invariants + end-to-end PUB→broker→observer
  asserting SSE byte-parity and counter correctness. **Passing.**

**Step 4 done (2026-06-22).** Synthesis barrier moves off the producer threads
onto the bus:
- `yyyyy/cpp_core/src/zmq_synthesis_reducer.{h,cpp}` — SUBs exactly the
  `agent.<name>.done` topics for the run's participants and `wait(expected,
  timeout)` blocks until that many distinct done frames arrive. Soundness: each
  producer commits `outputs[name]` under `out_mu` **before** publishing its done
  (modes file ~84), so "all dones seen" ⇒ "all outputs committed".
- Wiring (`coordinator_routes_architect_stream_modes.cpp`): the reducer is
  created **before** the threads (subscriptions settle first), then becomes the
  release gate ahead of a now-residual cleanup `join()`. Bounded by the
  per-agent deadline +5s (override `MATRIX_ZMQ_REDUCER_TIMEOUT_MS`); a missing
  done logs a WARN and `join()` backstops correctness. The per-agent deadline
  still self-cancels a straggler (unchanged).
- Shared `bus_enabled()` / `env_host()` / `env_port()` hoisted into
  `zmq_topics.h`; publisher de-duped onto them.
- Build: reducer added to `build_cpp_binaries.sh` (both copies). Coordinator
  **builds + links** with the reducer in the modes path.
- Gate: `zmq-bridge` `ctest` adds `synthesis_reducer` — full release on all
  dones, **bounded** partial count on a straggler, and token/error frames
  excluded from the barrier. **Passing (3/3).**

**Step 5 done (2026-06-23).** Parity gate green — **sprint complete**:
- `observer/tests/parity_test.cpp` — drives a fixed scripted architect run (3
  agents, interleaved token batches, per-agent done, one synth final) through
  the **real** production components: `EventPublisher` → broker →
  `ObserverRuntime`+`SseGateway`, with `SynthesisReducer` as the barrier.
  Asserts the ZMQ path reproduces the HTTP/SSE path's `{agents, final}`
  **byte-for-byte** and the event-name sequence matches (catches any
  topic↔event inversion). Reducer releases on bus dones (no `join()`).
- `scripts/observer_zmq_parity.sh` + root `Makefile` target
  `observer-zmq-parity` — builds + runs both suites and renders
  `docs/OBSERVER-ZMQ-SIGNOFF.md`. `REMOTE_REQUIRE=0` (default) = harness
  authoritative; `=1` additionally requires a reachable coordinator.
- Result: **PASS — 6/6** (libzmq · zmq_topics · publisher_seam ·
  synthesis_reducer · observer · parity).

All steps 0–5 complete. The bus path is fully built and gated behind
`MATRIX_ZMQ_BUS=1`; the default coordinator remains pure HTTP/SSE until the
flag flips. Future work (out of sprint): make agents separate worker processes
so the residual cleanup `join()` disappears and the reducer is the sole barrier.

**Live validation (2026-06-23).** Ran the new libzmq-linked coordinator as a
parallel instance (`MATRIX_ZMQ_BUS=1 MATRIX_COORDINATOR_PORT=8001`) reusing the
active config + live llama backends, with `zmq_broker` and the `observer` tap
attached. One `/api/architect/stream` request (router mode → selected
`database` + `optimizer`):
- Publisher connected (`[zmq-pub] connected to broker XSUB`); every SSE frame
  also appeared on the bus — `agent.<name>.token/.done`, and agent-less
  run-level events (`selected`/`metrics`/`session`) as `run.<id>.<event>`.
- Bus payloads were **byte-identical** to the SSE `data:` payloads (live parity).
- `[zmq-reducer] SUB … for 2 done topic(s)` released with **zero WARN** — the
  synthesis barrier fired off the 2 bus `agent_done` frames (the exact routed
  participants), not via timeout. The run completed normally (`event: done`).
- `REMOTE_REQUIRE=1 COORD_URL=…:8001 make observer-zmq-parity` → **PASS 7/7**.
  The live stack on `:8000` was left untouched.
