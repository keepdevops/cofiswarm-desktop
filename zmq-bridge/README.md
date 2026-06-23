# zmq-bridge — Sprint 60 Subject→Observer broker

Replaces the coordinator's in-process HTTP/SSE token fan-out with a ZeroMQ bus.
Agent workers **PUB** token/done/error frames; the SSE gateway, metrics, logger,
and synthesis reducer attach as independent **SUB** observers — the producer
never knows they exist.

```
workers ──PUB──▶ XSUB:5560  [zmq_broker]  XPUB:5561 ──SUB──▶ observers
```

## Wire format

Two-frame multipart message — `[topic, payload]`:

| Topic                  | Payload                       |
|------------------------|-------------------------------|
| `agent.<name>.token`   | token-batch text              |
| `agent.<name>.done`    | JSON status                   |
| `agent.<name>.error`   | JSON message                  |
| `run.<id>.final`       | synthesized final answer      |

SUB matching is byte-prefix: `agent.` gets every agent; `agent.foreman.` narrows
to one. `<name>`/`<id>` are sanitized (`.`/space → `_`) so they can't break the
grammar. The schema lives in `include/zmq_topics.h` — the single source of truth
shared by the publisher seam, broker, and observers.

## Build & test

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure   # topic invariants + round-trip
./build/zmq_broker                           # Ctrl-C for clean shutdown
```

Ports override via `MATRIX_ZMQ_XSUB` / `MATRIX_ZMQ_XPUB` (defaults 5560 / 5561).

## Prereqs (Sprint 60 step 0)

`brew install zeromq cppzmq pkgconf` — verify with `pkg-config --modversion libzmq`.

## Status

- **Step 1 done** — broker + topic schema; single token frame round-trips
  worker→broker→observer (`ctest zmq_topics`).
- **Step 2 done** — publisher seam (`yyyyy/cpp_core/src/zmq_event_publisher.*`)
  re-targets the coordinator's `write_event` → PUB with no caller change,
  env-guarded by `MATRIX_ZMQ_BUS=1`. Gate: `ctest publisher_seam` (seam frames →
  bus topics + SSE parity). Coordinator builds + links libzmq.
- **Step 3 done** — observers (`../observer/`): SseGateway · Metrics · Logger.
- **Step 4 done** — synthesis reducer (`yyyyy/cpp_core/src/zmq_synthesis_reducer.*`)
  counts `agent_done` off the bus as the cascade barrier in place of
  `threads.join()`. Gate: `ctest synthesis_reducer` (release on all dones,
  bounded on a straggler, noise excluded).
- Next: step 5 (parity gate — `/api/architect` over ZMQ == HTTP).
