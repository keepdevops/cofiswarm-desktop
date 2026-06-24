
#!/bin/bash

REQUIRED_ENV="mlx-env"

if [[ "$CONDA_DEFAULT_ENV" != "$REQUIRED_ENV" ]]; then
    echo "ERROR: This script must be run from the Conda environment '$REQUIRED_ENV'."
    echo "Current environment: ${CONDA_DEFAULT_ENV:-none}"
    echo ""
    echo "Activate the correct environment with:"
    echo "    conda activate $REQUIRED_ENV"
    exit 1
fi

echo "Running in correct environment: $CONDA_DEFAULT_ENV"
