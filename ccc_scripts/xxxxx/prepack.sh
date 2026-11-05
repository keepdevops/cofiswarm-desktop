#!/bin/bash
# npm runs this for `npm pack`, including --dry-run. A dist/ from build-dist.sh is
# the build that was verified and scanned, so ship it as it stands: restaging would
# rewrite it in place and leave SHA256SUMS describing files that no longer exist.
# Refuse one that is not a clean build of this checkout. With no such build, stage
# as usual.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
cd "$ROOT"

if [ ! -f dist/BUILD_INFO.json ]; then
  npm run build
  npm run stage:dist
  exit 0
fi

refuse() {
  echo "[prepack] ERROR: $1. Run ccc_scripts/build-dist.sh (stack down first), then pack again." >&2
  exit 1
}

bash ccc_scripts/verify-dist.sh || refuse "dist/ failed verify-dist"

info="$(node -p "const i = require('./dist/BUILD_INFO.json'); i.commit + ' ' + i.dirty")"
head="$(git rev-parse HEAD)" || refuse "cannot read the current commit"
[ "${info% *}" = "$head" ] || refuse "dist/ was built from ${info% *}, not the current commit $head"
[ "${info#* }" = "false" ] || refuse "dist/ was built from uncommitted changes"
[ -z "$(git status --porcelain)" ] || refuse "the checkout has uncommitted changes"

echo "[prepack] shipping the existing dist/ build of $head"
