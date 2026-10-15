#!/bin/bash

# The control-plane env: brewctl, the orchestration package, the RAG sidecar.
# Required for every engine — it is NOT the vLLM backend env. That one is
# 'matrix-vllm', resolved independently by matrix_env.cpp; do not conflate them.
REQUIRED_ENV="vllm-env"

if [[ "$CONDA_DEFAULT_ENV" != "$REQUIRED_ENV" ]]; then
    echo "ERROR: This script must be run from the Conda environment '$REQUIRED_ENV'."
    echo "Current environment: ${CONDA_DEFAULT_ENV:-none}"
    echo ""
    echo "Activate the correct environment with:"
    echo "    conda activate $REQUIRED_ENV"
    exit 1
fi

echo "Running in correct environment: $CONDA_DEFAULT_ENV"
