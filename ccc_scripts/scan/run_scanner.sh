#!/bin/bash
# Run one vulnerability scanner against one target and record the result.
#
#   run_scanner.sh TOOL TARGET AREA OUT_DIR SEVERITIES [PLATFORM]
#     TOOL        trivy-sbom | grype-sbom | trivy-image
#     SEVERITIES  comma list, e.g. HIGH,CRITICAL
#
# Writes OUT_DIR/AREA.TOOL.{json,txt} and prints one line:
#   "<n> findings (<f> with a fix)"
# Exit 0 = clean, 1 = findings at SEVERITIES, 2 = the scanner itself failed.
set -uo pipefail

if [ $# -lt 5 ]; then
  echo "usage: $0 TOOL TARGET AREA OUT_DIR SEVERITIES [PLATFORM]" >&2
  exit 2
fi
tool=$1 target=$2 area=$3 out=$4 sev=$5 plat=${6:-}
base="$out/$area.$tool"
log="$base.log"

fail() { echo "ERROR: $tool on $target: $1 (log: $log)" >&2; tail -5 "$log" >&2; exit 2; }

case "$tool" in
  trivy-sbom)
    trivy sbom "$target" --severity "$sev" --format json --output "$base.json" >"$log" 2>&1 \
      || fail "trivy sbom failed"
    ;;
  trivy-image)
    trivy image --image-src remote ${plat:+--platform "$plat"} --severity "$sev" \
      --format json --output "$base.json" "$target" >"$log" 2>&1 \
      || fail "trivy image failed"
    ;;
  grype-sbom)
    grype "sbom:$target" -q -o "json=$base.json" -o "table=$base.txt" >"$log" 2>&1 \
      || fail "grype failed"
    ;;
  *)
    echo "ERROR: unknown tool '$tool'" >&2
    exit 2
    ;;
esac

[ -s "$base.json" ] || fail "no JSON report written"

case "$tool" in
  trivy-*)
    trivy convert --format table --output "$base.txt" "$base.json" >>"$log" 2>&1 \
      || fail "trivy convert failed"
    filter='[.Results[]?.Vulnerabilities[]?]'
    fixed='map(select((.FixedVersion // "") != ""))'
    ;;
  grype-sbom)
    # grype has no severity filter on output; apply SEVERITIES here
    filter='[.matches[] | select(.vulnerability.severity | ascii_upcase | IN($sev | split(",")[]))]'
    fixed='map(select(.vulnerability.fix.state == "fixed"))'
    ;;
esac

n=$(jq --arg sev "$sev" "$filter | length" "$base.json") || fail "cannot parse $base.json"
f=$(jq --arg sev "$sev" "$filter | $fixed | length" "$base.json") || fail "cannot parse $base.json"
echo "$n findings ($f with a fix)"
[ "$n" -eq 0 ]
