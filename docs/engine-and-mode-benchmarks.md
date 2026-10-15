# Engine and coordinator-mode benchmarks — Linux / RTX 3080 Ti

**Date:** 2026-08-14
**Harness:** `ccc_scripts/bench` (see its README for the air-gap guarantees)
**Reproduce:**

```bash
cd ccc_scripts
python3 -m bench engine --engine llama-gpu    # profile: balanced
python3 -m bench engine --engine llama-cpu    # profile: balanced
python3 -m bench engine --engine vllm         # profile: vllm
python3 -m bench modes                        # profile: balanced
```

Four independent measurements, deliberately not merged. The engine benchmarks hit
a serving process directly on its port with the coordinator bypassed entirely; the
mode benchmark goes through `/api/architect/stream` end to end. A number from one
does not explain the other.

---

## Test environment

| | |
|---|---|
| GPU | NVIDIA GeForce RTX 3080 Ti, 12 GB — driver 595.84 |
| CPU | Intel Xeon E5-2620 v4 @ 2.10 GHz, 16 threads |
| RAM | 31 GB |
| Engines | llama.cpp `llama-server`; vLLM (conda env `matrix-vllm`) |
| Samples | 3 reps per workload, median reported; one warmup discarded per target **and per concurrency level** |

Workloads are three fixed prompts (short / medium / long) with a pinned
`max_tokens` per tier, so the decode-rate comparison is not secretly a comparison
of how much each model chose to say. GPU tiers cap at 128/256/512 tokens; CPU
tiers cap at 32/64/128 against the *same* prompts — see the CPU section for why.

---

## 1. `llama-gpu` — GPU-resident llama.cpp groups (`balanced` profile)

| target | model | workload | TTFT | total | tokens | decode tok/s |
|---|---|---|---|---|---|---|
| `router1b:8085` | Llama-3.2-1B Q4_K_M | short | 0.021s | 0.29s | 119 | 430.0 |
| | | medium | 0.024s | 0.60s | 256 | **445.1** |
| | | long | 0.028s | 1.20s | 512 | 435.4 |
| `utility:8084` | Phi-4-mini Q4_K_M | short | 0.025s | 0.69s | 116 | 186.9 |
| | | medium | 0.033s | 1.23s | 224 | **187.6** |
| | | long | 0.052s | 2.00s | 352 | 179.8 |
| `coder7b:8086` | Qwen2.5-Coder-7B Q5_K_M | short | 0.026s | 0.97s | 115 | 121.2 |
| | | medium | 0.033s | 2.14s | 256 | **120.9** |
| | | long | 0.042s | 4.29s | 512 | 120.0 |

**llama-server self-reported timings** (medium; excludes HTTP framing):

| target | prefill tok/s | decode tok/s |
|---|---|---|
| `router1b:8085` | **7094** | 443.6 |
| `coder7b:8086` | 2490 | 121.4 |
| `utility:8084` | **139** | 197.0 |

**Concurrency, N=4:**

| target | wall | tokens | aggregate tok/s | TTFT p50 |
|---|---|---|---|---|
| `router1b:8085` | 2.37s | 1024 | 432.9 | **1.210s** |
| `utility:8084` | 2.61s | 828 | 316.8 | 0.099s |
| `coder7b:8086` | 3.89s | 929 | 238.7 | 0.061s |

### Two findings

**Phi-4-mini prefills 18× slower than the 7B** (139 vs 2490 tok/s) while decoding
55% *faster* (197 vs 121). Prefill and decode do not rank the same way here, so a
model chosen on decode rate can still be the wrong home for long-context work. It
serves 7 of the 13 agents.

**`router1b` queues under concurrency.** It has `parallel=1`, so at N=4 its TTFT
p50 goes 0.021s → 1.210s while aggregate throughput barely moves — the four
requests are serialised, not batched. This matters more than its raw speed
suggests: `foreman` on this port is the router mode's classifier, so it sits in
the critical path of every routed request.

---

## 2. `llama-cpu` — CPU-pinned group (`balanced` profile)

`reasoner14b:8088` — DeepSeek-R1-Distill-Qwen-14B Q4_K_M, pinned by `--device none`.

| workload | cap | TTFT | total | tokens | decode tok/s |
|---|---|---|---|---|---|
| short | 32 | 0.618s | 6.42s | 32 | 5.35 |
| medium | 64 | 0.629s | 12.96s | 64 | 5.12 |
| long | 128 | 0.659s | 26.42s | 128 | 4.93 |

Self-reported: **prefill 5.03 tok/s, decode 5.02 tok/s.**

| N | wall | tokens | aggregate tok/s | TTFT p50 |
|---|---|---|---|---|
| 2 | 25.86s | 128 | **4.95** | **13.547s** |

**Concurrency buys nothing.** 4.95 tok/s at N=2 against 4.9 serial, with TTFT
rising to 13.5s — pure queueing at `parallel=1`. This is why the CPU sweep is
`(1,2)` and not `(1,4,8)`: a wider sweep spends ten minutes re-measuring a queue.

**Prefill is the harsher number.** At 5.03 tok/s a 500-token prompt costs ~100s
before the first token, against ~0.2s on the GPU 7B — roughly **500× slower**,
where decode is only ~25× slower. Long prompts are disproportionately punishing.

**Why the shorter caps.** These rows use 32/64/128 tokens against the same prompts
as the GPU rows. At ~5 tok/s the GPU sizing costs ~100s for one `long` rep and
~15 min for a 3-rep set. Decode rate is flat in output length so the *rate* is
unaffected, but token **counts** are not comparable across placements — which is
why `llama-gpu` and `llama-cpu` are separate benchmarks rather than merged rows.

The `--device none` pin buys a 14B model that would not otherwise fit in 12 GB.
This table is its price.

---

## 3. `vllm` — vLLM AWQ (`vllm` profile)

`vllm7b:8100` — Qwen2.5-Coder-7B-Instruct-AWQ, `max_model_len` 16384,
`--gpu-memory-utilization 0.86`, `--enable-prefix-caching`. All 13 agents on one
server.

| workload | TTFT | total | tokens | decode tok/s |
|---|---|---|---|---|
| short | 0.031s | 0.89s | 122 | 139.4 |
| medium | 0.032s | 1.85s | 256 | **140.0** |
| long | 0.034s | 3.69s | 512 | 139.7 |

| N | wall | tokens | aggregate tok/s | TTFT p50 |
|---|---|---|---|---|
| 4 | 2.00s | 1024 | 512.5 | 0.062s |
| 8 | 1.99s | 1992 | **1002.1** | 0.062s |
| 16 | 2.21s | 4024 | **1820.2** | 0.110s |

**Near-linear scaling to 16 concurrent** at essentially constant wall time
(2.00s → 2.21s). Continuous batching is doing exactly what it exists for.

### vLLM vs llama.cpp, same 7B, same card

| | llama.cpp Q5_K_M | vLLM AWQ |
|---|---|---|
| serial decode | 120.9 tok/s | **140.0** (+16%) |
| 4 concurrent | 238.7 tok/s | **512.5** (2.1×) |
| 16 concurrent | not reachable (`parallel=4`) | **1820.2** |
| VRAM | ~6.3 GB, shares the card with 3 other models | 11.1 GB, owns the card |

That is the whole trade: vLLM is ~16% faster serially and **7.6× faster at 16-way
concurrency**, but claims its slice of *total* VRAM up front, so the price is one
model instead of four. `balanced` runs a 7B, a 3.8B, a 1B and a 14B at once;
`vllm` runs 13 agents against a single 7B. Quantisations differ (Q5_K_M vs AWQ),
so the serial gap is not purely engine.

---

## 4. Coordinator modes (`balanced` profile)

Fixed roster across all four modes:
`architect` (7B), `database`, `debugger` (7B), `foreman` (1B), `frontend`,
`synthesis`. CPU-pinned `reasoner` excluded.

| mode | prompt | TTFB | total | tokens | tok/s | agents | stdev |
|---|---|---|---|---|---|---|---|
| flat | short | 0.23s | 15.77s | 2052 | 126.6 | 5 | 0.91 |
| | medium | 0.33s | 16.76s | 2206 | 136.9 | 5 | 2.90 |
| | long | 0.49s | 23.25s | 3042 | 127.8 | 5 | 5.15 |
| pipeline | short | **0.09s** | 19.78s | 2704 | 137.1 | 6 | 1.27 |
| | medium | **0.06s** | 18.61s | 2830 | 141.3 | 6 | 1.48 |
| | long | **0.08s** | 22.52s | 3116 | 138.4 | 6 | 1.03 |
| cascade | short | 0.34s | 13.74s | 2043 | 148.7 | 6 | 4.42 |
| | medium | 0.36s | 20.60s | 3151 | **163.9** | 6 | 1.56 |
| | long | 0.32s | 24.56s | 3998 | **162.8** | 6 | 3.08 |
| router | short | 0.33s | **7.13s** | 1097 | 144.4 | 2 | 2.08 |
| | medium | 0.37s | **5.52s** | 618 | 112.8 | 1 | 0.60 |
| | long | 0.42s | **8.76s** | 1499 | 171.1 | 2 | 1.77 |

### Why the roster is pinned

The modes do **not** ship with the same roster — `flat` was configured down to two
agents while the others fell through to all thirteen. Benchmarking as-configured
compares roster sizes and calls the result a comparison of topologies. The harness
pins one roster on all four, snapshots the prior config, and restores it in a
`finally`.

### Findings

**Router is 2.6–3.4× faster than everything else** (5.5–8.8s vs 15–25s) because it
is the only mode that does not run the whole roster — it answers with 1–2 agents
where the others run 5–6. That is the entire story of the table; the per-agent
rates are all the same hardware.

**Pipeline has the best TTFB by 4–6×** (0.06–0.09s vs 0.23–0.49s), which is
counterintuitive for the slowest topology. It streams stage 1 immediately, while
`flat` and `cascade` fan out five agents that contend for two llama-servers before
the first token escapes. Pipeline also has the tightest variance — serial
execution has no contention to jitter.

**Pipeline is not the disaster its shape suggests.** Six serial generations land at
18.6–22.5s against flat's 15.8–23.3s — effectively a tie, because later stages
inherit shortening context and hit `max_tokens` less often.

**Cascade has the highest tok/s and the worst latency simultaneously.** It is flat
plus a synthesis pass, so it generates the most tokens — that is throughput of
work produced, not work needed.

### Caveats

- `router medium` selected **one** agent, not two, and is the odd row. With
  `max_select: 2` the classifier picks *up to* two; three reps of a
  nondeterministic classifier is a small sample.
- `flat long` has stdev 5.15s on a 23.25s median — >20% spread. The parallel modes
  are the noisy ones, for the contention reason above. Three reps is not enough to
  trust that row precisely.

---

## Measurement traps found while building this

Recorded because each one produced a plausible, wrong number first:

1. **`HTTPResponse.read(n)` blocks until n bytes accumulate**, collapsing
   time-to-first-token into total wall time. `read1` is required.
2. **Reasoning models stream into `reasoning_content`, not `content`.** DeepSeek-R1
   scored 0.00 tok/s with no first token despite emitting 512 tokens, because every
   delta landed in the field that was not being read.
3. **A serial warmup only warms batch size 1.** The first vLLM sweep at N=8 took
   9.75s to first token and reported 169 tok/s — worse than N=4 — then 1002 tok/s
   on every later run. Plain `curl` showed no stall (TTFB ~0.017s for 8
   concurrent), which is what identified it as a harness artifact. `concurrent_sweep`
   now warms each concurrency level.
4. **First-touch outliers survive at the tail.** `llama-cpu` `long` rep1 had a
   10.17s TTFT against ~0.64s for reps 2–3. The median absorbs it; a single sample
   would not.

---

## Config note

`swarm-config.json` had lost its `router` mode block entirely, so
`run_stream_router_mode` fell back to `agents.front()` and every routed request was
classified by **`architect` (the 7B coder)** instead of the intended 1B `foreman`.
`ccc_config/coordinator.json` had the correct values all along; the live generated
config had drifted, and profile activation preserves the coordinator block rather
than re-deriving it, so the drift persisted. Restored to
`{"classifier": "foreman", "max_select": 2}` before the mode benchmark was run —
these numbers reflect the corrected config.
