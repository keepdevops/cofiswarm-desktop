# observer — Sprint 60 bus consumers

Independent **SUB** observers that attach to the ZMQ bus (broker XPUB:5561) and
react to `[topic, payload]` frames without the producer knowing they exist.

```
broker XPUB:5561 ──SUB──▶ ObserverRuntime ──▶ SseGateway · MetricsObserver · LoggerObserver
```

## Components

| Piece | Role |
|-------|------|
| `ObserverRuntime` (`observer_runtime.*`) | Owns the SUB socket, polls the bus, fans each frame out to every registered observer; clean `stop()`. |
| `SseGateway` (`observers.h`) | **Parity seam.** Inverts the publisher via `sse_event_for_topic()` and rebuilds the exact `event: <e>\ndata: <json>\n\n` bytes the coordinator's inline writer emits — relayed to a sink. |
| `MetricsObserver` | Atomic counters: tokens / dones / errors / finals / frames / bytes. |
| `LoggerObserver` | One length-capped, single-line log entry per frame. |
| `observer` (binary) | Passive bus tap: Logger + Metrics, prints a summary on Ctrl-C. |

The topic→event mapping lives in `zmq-bridge/include/zmq_topics.h`
(`sse_event_for_topic`) so the publisher and gateway can never drift.

## Build & test

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure   # decode + relay/metrics + SSE parity
./build/observer                             # tap the live bus; Ctrl-C to stop
```

Endpoint override: `MATRIX_ZMQ_HOST` / `MATRIX_ZMQ_XPUB` (defaults 127.0.0.1 / 5561).

## Status

- **Step 3 done** — runtime + three observers; gateway emits byte-identical SSE
  frames (verified end-to-end PUB→broker→observer in `ctest observer`).
- **Step 5 done** — `ctest parity` drives the real publisher + broker + gateway
  + reducer and asserts the ZMQ `/api/architect` path reproduces the HTTP path's
  `{agents, final}` byte-for-byte. Gate: `make observer-zmq-parity` renders
  `docs/OBSERVER-ZMQ-SIGNOFF.md` (**6/6**).
