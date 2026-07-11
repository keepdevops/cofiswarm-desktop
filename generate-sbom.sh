#!/bin/bash
# generate-sbom.sh - Generate SPDX + CycloneDX SBOMs for Cofiswarm
# Run this whenever dependencies change

set -e

echo "=================================================="
echo "Generating SBOMs for Cofiswarm..."
echo "=================================================="

cd "$(dirname "$0")"

# Ensure Syft is available
if ! command -v syft &> /dev/null; then
    echo "Syft not found. Installing to ~/bin..."
    mkdir -p ~/bin
    curl -sSfL https://raw.githubusercontent.com/anchore/syft/main/install.sh | sh -s -- -b ~/bin
    export PATH="$HOME/bin:$PATH"
fi

# Generate SBOMs
syft dir:. \
  -o spdx-json=Cofiswarm-SBOM.spdx.json \
  -o cyclonedx-json=Cofiswarm-SBOM.cdx.json \
  -o spdx=Cofiswarm-SBOM.spdx

echo ""
echo "✅ SBOMs successfully generated!"
echo ""
ls -lh Cofiswarm-SBOM.*

echo ""
echo "Files ready:"
echo "   • Cofiswarm-SBOM.spdx.json     (SPDX JSON)"
echo "   • Cofiswarm-SBOM.cdx.json      (CycloneDX JSON)"
echo "   • Cofiswarm-SBOM.spdx          (SPDX Tag-Value)"
