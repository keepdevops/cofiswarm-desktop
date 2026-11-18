#!/usr/bin/env bash
# install-linux-python.sh — Python sidecar deps for the Linux from-source installer.
# Sourced by install-linux.sh AFTER install-linux-pkgs.sh (it uses log/warn/err/
# hint from there); not meant to run alone. Split out of install-linux.sh for size.
#
# Exports: stage_python_deps — stage 8/9. It reads PY_MODE, PY, ROOT and
# ASSUME_YES and sets CONDA_BIN and friends as GLOBALS (no `local`), because
# stage 9 (pre-flight) reads them afterwards. Its `exit 1`s end the installer.

# requirements.txt carries PEP 508 markers on mlx / mlx-lm, so pip resolves them
# away here — no stripped copy needed. The sidecars run fine without them (the
# MLX embedder and MLX backends stay unavailable — use the hash embedder).
stage_python_deps() {
  if [ "$PY_MODE" = conda-create ]; then
    # environment-linux.yml is committed, not derived: it is environment.yml minus
    # the 'apple' channel and the mlx pip block. It used to be generated here by an
    # awk script that keyed on exact indentation inside the pip: block — a reformat
    # of environment.yml would have silently produced a half-stripped env.
    ENVYML_LINUX="$ROOT/environment-linux.yml"
    [ -f "$ENVYML_LINUX" ] || { err "missing $ENVYML_LINUX — incomplete checkout?"; exit 1; }

    CONDA_BIN=""
    for c in mamba conda micromamba; do
      command -v "$c" >/dev/null 2>&1 && { CONDA_BIN="$c"; break; }
    done
    [ -n "$CONDA_BIN" ] || { err "--conda given but no mamba/conda/micromamba on PATH. Install Miniforge, or drop --conda to use a venv."; exit 1; }

    # Both invariants are load-bearing, so assert them rather than trusting the file.
    grep -q '^name:[[:space:]]*vllm-env' "$ENVYML_LINUX" \
      || { err "$ENVYML_LINUX lacks 'name: vllm-env' — cofiswarm-2-launch.sh would reject the env."; exit 1; }
    if grep -qE '^[[:space:]]*-[[:space:]]*mlx([-_][a-z]+)*[[:space:]]*$' "$ENVYML_LINUX"; then
      err "$ENVYML_LINUX still lists an mlx package — those are Apple-Silicon only and will not solve on Linux."
      exit 1
    fi

    # `env create` refuses to touch an existing env — and a half-built one (a bare
    # `conda create -n vllm-env` with no python in it) is exactly what needs filling
    # in. Pick the verb from what is already on disk.
    CONDA_VERB=create
    "$CONDA_BIN" env list | grep -qE "(^|/)vllm-env[[:space:]/]" && CONDA_VERB=update
    log "conda env 'vllm-env': running 'env $CONDA_VERB' with $CONDA_BIN (this takes several minutes)…"
    "$CONDA_BIN" env "$CONDA_VERB" -y -f "$ENVYML_LINUX" 2>/dev/null \
      || "$CONDA_BIN" env "$CONDA_VERB" -f "$ENVYML_LINUX" \
      || { err "conda env $CONDA_VERB failed — see the solver output above."; exit 1; }
    log "conda env 'vllm-env' ready ✓ — activate it before ./ccc_scripts/cofiswarm-2-launch.sh"

  elif [ "$PY_MODE" = conda-active ] || [ "$PY_MODE" = venv ]; then
    REQ="$ROOT/COMPUTE/orchestration/requirements.txt"
    [ -f "$REQ" ] || { err "missing $REQ — incomplete checkout?"; exit 1; }

    # Guard the marker contract. If an mlx pin ever loses its marker, pip would try
    # to build an Apple-Silicon-only wheel here and fail deep inside stage 5 — with
    # a resolver error that says nothing about the real cause. Catch it up front.
    if grep -qE '^[[:space:]]*mlx(-lm)?[[:space:]]*[=<>!~]' "$REQ" \
       && ! grep -qE '^[[:space:]]*mlx[[:space:]]*[=<>!~][^;]*;.*sys_platform' "$REQ"; then
      err "$REQ pins mlx without a PEP 508 environment marker — it cannot install on Linux."
      err "Expected:  mlx==<ver>; sys_platform == \"darwin\" and platform_machine == \"arm64\""
      exit 1
    fi

    if [ "$PY_MODE" = conda-active ]; then
      # Already inside a conda env, so it IS the target environment — a venv on top
      # would only shadow it and split the deps across two interpreters. Install in
      # place with the env's own pip.
      log "conda env '${CONDA_DEFAULT_ENV:-?}' is active ($CONDA_PREFIX) — installing sidecar deps into it, no venv."
      [ "${CONDA_DEFAULT_ENV:-}" = base ] \
        && warn "that is the conda 'base' env — a dedicated env (conda create -n vllm-env python=3.11) keeps base clean."
      "$PY" -m pip install -r "$REQ" \
        || { err "sidecar dependency install failed in '$CONDA_PREFIX' — re-run with --no-python for a C++-only install."; exit 1; }
      COMPILE_PY="$PY"
    else
      log "no conda env active — creating venv at $ROOT/.venv …"
      "$PY" -m venv "$ROOT/.venv" \
        || { err "venv creation failed — install the python3-venv package for your distro."; exit 1; }
      "$ROOT/.venv/bin/pip" install --upgrade pip >/dev/null \
        || warn "pip self-upgrade failed — continuing with the bundled pip."
      "$ROOT/.venv/bin/pip" install -r "$REQ" \
        || { err "sidecar dependency install failed — re-run with --no-python for a C++-only install."; exit 1; }
      COMPILE_PY="$ROOT/.venv/bin/python"
    fi
    # Precompile the sidecar sources (.pyc is version-specific) so the first
    # start doesn't pay for it, and an install tree the service user cannot
    # write to doesn't recompile on every start.
    "$COMPILE_PY" -m compileall -q -j 0 "$ROOT/COMPUTE" "$ROOT/DATA" \
      || { err "bytecode compile failed — a sidecar source file has an error (see above)."; exit 1; }
    log "Python sidecars ready ✓ (orchestrate :3003, rag-ingest :8001)"
  else
    log "--no-python: skipping sidecar deps — orchestrate modes and RAG will be disabled."
  fi
}
