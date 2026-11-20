"""CLI for the benchmark harness.

    python3 -m bench engine --engine llama
    python3 -m bench engine --engine vllm
    python3 -m bench modes

Run from `ccc_scripts/` (or with it on PYTHONPATH). Everything is loopback-only
and stdlib-only; see the package docstring for the air-gap guarantees.
"""
from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

from . import modes as modes_mod
from . import report, targets
from .engines import llama as llama_engine
from .engines import vllm as vllm_engine

logger = logging.getLogger("bench")

ENGINES = {"llama": llama_engine, "vllm": vllm_engine}


def _parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="python3 -m bench",
        description="Benchmark the Matrix swarm: one engine, or the coordinator modes.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    # Shared flags live on a parent parser rather than the top level, so they can
    # be written AFTER the subcommand where anyone would naturally put them.
    # Declaring them in both places instead is the classic argparse trap: the
    # subparser's default overwrites a value given before the subcommand.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--config", help="config to read (default: the running stack's active config, "
                        "the only copy with engine ports)")
    common.add_argument("--reps", type=int, default=3, help="repetitions per workload")
    common.add_argument("--out", help="write raw per-run rows as JSONL to this path")
    common.add_argument("--report", help="APPEND a timestamped text block of the "
                                        "results to this file (created if absent)")
    common.add_argument("-v", "--verbose", action="store_true", help="debug logging")

    eng = sub.add_parser("engine", parents=[common],
                         help="benchmark a serving engine directly")
    eng.add_argument("--engine", choices=sorted(targets.TARGET_SPECS), required=True,
                     help="llama = every llama group (CPU-pinned skipped unless "
                          "--include-cpu); llama-gpu / llama-cpu = only that "
                          "placement; vllm = the vLLM server")
    eng.add_argument("--port", type=int, action="append",
                     help="restrict to this port (repeatable); default is every "
                          "server group found for the engine")
    eng.add_argument("--concurrency", default=None,
                     help="comma-separated levels, e.g. 1,4,8 (default per engine)")
    eng.add_argument("--include-cpu", action="store_true",
                     help="also benchmark server groups pinned to CPU with "
                          "--device none. Skipped by default: at ~5 tok/s a 14B "
                          "CPU group takes ~10min and its slowness is a "
                          "deliberate config choice, not a measurement")
    eng.add_argument("--no-warmup", action="store_true")

    mod = sub.add_parser("modes", parents=[common],
                         help="benchmark the coordinator dispatch modes")
    mod.add_argument("--mode", action="append", choices=list(modes_mod.MODES),
                     help="restrict to this mode (repeatable)")
    mod.add_argument("--coordinator-port", type=int, default=8000)
    mod.add_argument("--include-cpu", action="store_true",
                     help="keep CPU-pinned agents in the fixed roster (they will "
                          "dominate wall time)")
    mod.add_argument("--no-warmup", action="store_true")
    return ap


def cmd_engine(args) -> int:
    backend, placement = targets.TARGET_SPECS[args.engine]
    module = ENGINES[backend]
    path = targets.config_path(args.config)
    found = targets.discover(args.engine, path)
    if args.port:
        found = [t for t in found if t.port in set(args.port)]
        if not found:
            logger.error("no %s targets on port(s) %s", args.engine, args.port)
            return 1

    # `llama-cpu` asked for CPU groups by name, so the skip-CPU default must not
    # apply — it would filter out exactly the targets the command exists to
    # measure and then report "nothing to do".
    if not args.include_cpu and placement != "cpu":
        # Announced, never silent: an omitted target must not read as an absent one.
        for t in found:
            if t.cpu_pinned:
                logger.warning("SKIPPING CPU-pinned target %s (%s) — pass "
                               "--include-cpu, or use --engine llama-cpu",
                               t.label, t.model_name)
        found = [t for t in found if not t.cpu_pinned]
        if not found:
            logger.error("every %s target is CPU-pinned; use --engine llama-cpu",
                         args.engine)
            return 1

    conc = None
    if args.concurrency:
        conc = tuple(int(x) for x in args.concurrency.split(",") if x.strip())

    print(report.banner(f"{args.engine} — {len(found)} server group(s)"))
    for t in found:
        print(f"  {t.label:16s} {t.model_name:52s} "
              f"ctx={t.context} parallel={t.parallel} "
              f"{'CPU-PINNED' if t.cpu_pinned else 'GPU'} "
              f"agents={','.join(t.agents)}")

    rows: list[dict] = []
    for t in found:
        kwargs = {"reps": args.reps, "warmup": not args.no_warmup}
        if conc:
            kwargs["concurrency"] = conc
        rows.extend(module.run(t, **kwargs))

    body = _print_engine_tables(rows)
    if args.report:
        report.append_report(
            Path(args.report), f"engine: {args.engine}", body,
            {"targets": ", ".join(t.label for t in found),
             "models": ", ".join(sorted({t.model_name for t in found})),
             "reps": args.reps,
             "concurrency": ",".join(map(str, conc)) if conc else "engine default"})
    _finish(rows, args.out)
    return 0


def _print_engine_tables(rows: list[dict]) -> str:
    out: list[str] = []

    def emit(text: str) -> None:
        print(text)
        out.append(text)

    serial = [r for r in rows if r.get("kind") == "serial"]
    if serial:
        emit(report.banner("Serial — median of reps"))
        table_rows = []
        for target in sorted({r["target"] for r in serial}):
            for workload in ("short", "medium", "long"):
                sel = [r for r in serial
                       if r["target"] == target and r.get("workload") == workload]
                if not sel:
                    continue
                table_rows.append([
                    target, sel[0].get("model", "-"), workload,
                    report.median(sel, "ttft_s"), report.median(sel, "total_s"),
                    report.median(sel, "completion_tokens"),
                    report.median(sel, "decode_tok_s"),
                    report.median(sel, "e2e_tok_s"),
                ])
        emit(report.table(
            ["target", "model", "workload", "TTFT s", "total s",
             "tokens", "decode t/s", "e2e t/s"],
            table_rows, aligns=["l", "l", "l"]))

    timings = [r for r in rows if r.get("kind") == "server_timings"]
    if timings:
        emit(report.banner("llama-server self-reported timings (medium)"))
        emit(report.table(
            ["target", "prompt t/s", "predict t/s", "prompt ms", "predict ms"],
            [[r["target"], r.get("prompt_per_s"), r.get("predicted_per_s"),
              r.get("prompt_ms"), r.get("predicted_ms")] for r in timings],
            aligns=["l"]))

    conc = [r for r in rows if r.get("kind") == "concurrent"]
    if conc:
        emit(report.banner("Concurrency — aggregate throughput"))
        emit(report.table(
            ["target", "N", "wall s", "tokens", "aggregate t/s",
             "TTFT p50 s", "TTFT max s"],
            [[r["target"], r["concurrency"], r["wall_s"], r["total_tokens"],
              r["aggregate_tok_s"], r.get("ttft_p50_s"), r.get("ttft_max_s")]
             for r in conc], aligns=["l"]))

    metrics = [r for r in rows if r.get("kind") == "metrics"]
    if metrics:
        emit(report.banner("vLLM /metrics delta"))
        for r in metrics:
            extras = {k: v for k, v in r.items()
                      if k.startswith("vllm:")}
            emit(f"  {r['target']}: " + ", ".join(f"{k}={v:g}" for k, v in extras.items()))
    return "\n".join(out)

def cmd_modes(args) -> int:
    path = targets.config_path(args.config)
    only = tuple(args.mode) if args.mode else modes_mod.MODES
    rows = modes_mod.run(path, reps=args.reps, only=only,
                         include_cpu=args.include_cpu,
                         port=args.coordinator_port,
                         warmup=not args.no_warmup)

    print(report.banner("Coordinator modes — median of reps, fixed roster"))
    table_rows = []
    for mode in only:
        for prompt in ("short", "medium", "long"):
            sel = [r for r in rows if r["mode"] == mode and r.get("prompt") == prompt]
            if not sel:
                continue
            table_rows.append([
                mode, prompt,
                report.median(sel, "ttfb_s"), report.median(sel, "total_s"),
                report.median(sel, "completion_tokens"),
                report.median(sel, "tok_s"),
                report.median(sel, "agents_done"),
                report.stdev(sel, "total_s"),
            ])
    body = report.table(
        ["mode", "prompt", "TTFB s", "total s", "tokens", "tok/s",
         "agents", "stdev s"],
        table_rows, aligns=["l", "l"])
    print(body)
    if args.report:
        roster = rows[0].get("roster_size") if rows else "?"
        report.append_report(
            Path(args.report), "coordinator modes", body,
            {"modes": ", ".join(only), "reps": args.reps,
             "roster_size": roster,
             "note": "fixed roster across all modes; CPU-pinned agents excluded"})
    _finish(rows, args.out)
    return 0


def _finish(rows: list[dict], out: str | None) -> None:
    fails = report.failures(rows)
    if fails:
        print(report.banner(f"{len(fails)} error(s) recorded during the run"))
        for f in fails[:40]:
            print(f"  {f}")
        if len(fails) > 40:
            print(f"  ... and {len(fails) - 40} more")
    if out:
        report.write_jsonl(Path(out), rows)
        print(f"\nraw rows -> {out}")


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(levelname)s %(name)s: %(message)s")
    try:
        return cmd_engine(args) if args.cmd == "engine" else cmd_modes(args)
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        logger.error("%s", exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())
