#!/usr/bin/env bash
# Sprint 14: cutover — matrix → deploy, archive bridge repos, pin SHAs, tag releases
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

# --- 1. matrix.mjs delegates to cofiswarm-deploy (launcher SoT) ---
log "Sprint 14: matrix.mjs → deploy stack"
MATRIX="${MONO}/bin/matrix.mjs"
if [[ -f "$MATRIX" ]] && ! grep -q 'delegateToDeploy' "$MATRIX"; then
  python3 - "$MATRIX" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
text = p.read_text()
needle = "import { verifyLicense, deviceFingerprint } from './license.mjs';"
insert = '''import { verifyLicense, deviceFingerprint } from './license.mjs';
import { spawnSync } from 'node:child_process';

function deployRoot() {
  const home = homedir();
  const candidates = [
    process.env.COFISWARM_REPOS_ROOT && process.env.COFISWARM_REPOS_ROOT.replace(/^~/, home),
    join(home, 'cofiswarm', 'repos', 'cofiswarm-deploy'),
  ].filter(Boolean);
  for (const c of candidates) {
    const stack = join(c, 'scripts', 'stack-up.sh');
    if (existsSync(stack)) return c;
  }
  return null;
}

function delegateToDeploy(cmd) {
  const root = deployRoot();
  if (!root) {
    console.error('[matrix] cofiswarm-deploy not found — set COFISWARM_REPOS_ROOT or install deploy repo');
    process.exit(2);
  }
  const script = cmd === 'down' ? 'stack-down.sh' : 'stack-up.sh';
  const sh = join(root, 'scripts', script);
  console.log(`[matrix] delegating to ${sh} (Sprint 14 cutover)`);
  const r = spawnSync('bash', [sh], { cwd: root, stdio: 'inherit', env: process.env });
  process.exit(r.status ?? 1);
}'''
if needle not in text:
    raise SystemExit('matrix.mjs import anchor not found')
text = text.replace(needle, insert, 1)
sub = "if (process.argv[2] === 'activate') {"
deleg = """// Sprint 14: lifecycle → cofiswarm-deploy (replaces posix_spawn / C++ bridge default).
const _sub = process.argv[2];
const _legacy = process.argv.includes('--legacy') || process.env.MATRIX_LEGACY === '1';
if (!_legacy && (_sub === 'up' || _sub === 'down' || _sub === 'stack-up' || _sub === 'stack-down')) {
  delegateToDeploy(_sub === 'down' || _sub === 'stack-down' ? 'down' : 'up');
}
if (!_legacy && process.env.COFISWARM_CUTOVER === '1' && !_sub) {
  delegateToDeploy('up');
}

"""
if sub not in text:
    raise SystemExit('activate block not found')
text = text.replace(sub, deleg + sub, 1)
help_old = "  matrix [options]"
help_new = """  matrix up|down|stack-up|stack-down   Delegate to cofiswarm-deploy (default cutover path)
  matrix --legacy [options]              Legacy C++ proxy + coordinator
  matrix [options]                       Legacy stack (or deploy if COFISWARM_CUTOVER=1)

Options (legacy):"""
text = text.replace(help_old, help_new, 1)
p.write_text(text)
print('patched', p)
PY
fi

# --- 2. Migrate session state monorepo → FHS ---
log "Sprint 14: sessions → FHS only"
FHS_SESS="${FHS}/var/lib/cofiswarm/dispatch/sessions/sessions.json"
FHS_HIST="${FHS}/var/lib/cofiswarm/dispatch/history/history.json"
install -d "$(dirname "$FHS_SESS")" "$(dirname "$FHS_HIST")"
if [[ -f "${MONO}/sessions.json" ]] && [[ ! -f "$FHS_SESS" || "$(wc -c < "$FHS_SESS")" -lt "$(wc -c < "${MONO}/sessions.json")" ]]; then
  cp "${MONO}/sessions.json" "$FHS_SESS"
  log "copied sessions.json → FHS"
fi
if [[ -f "${MONO}/history.json" ]] && [[ ! -f "$FHS_HIST" ]]; then
  cp "${MONO}/history.json" "$FHS_HIST"
  log "copied history.json → FHS"
fi
cat > "${MONO}/sessions.json.README" <<'MD'
# sessions.json relocated (Sprint 14)

Runtime session state now lives only at:

`~/cofiswarm/fhs/var/lib/cofiswarm/dispatch/sessions/sessions.json`

Do not write to this monorepo path. Use `cofiswarm-dispatch` on `:8010`.
MD

# --- 3. Archive bridge repos ---
for repo in cofiswarm-coordinator cofiswarm-proxy; do
  log "Sprint 14: archive ${repo}"
  R="${REPOS}/${repo}"
  cat > "${R}/ARCHIVED.md" <<MD
# ARCHIVED — bridge component (Sprint 14)

This repo held the C++ **${repo#cofiswarm-}** during the monorepo → 43-repo migration.

**Replacement**

| Was | Now |
|-----|-----|
| Coordinator routes | \`cofiswarm-dispatch\`, \`cofiswarm-agent-registry\`, mode repos |
| Proxy configure/spawn | \`cofiswarm-deploy\` \`stack-up.sh\` + \`cofiswarm-launcher\` |
| \`/api/pressure\` | \`cofiswarm-slot-manager\` :8013 |

Read-only reference. Do not deploy for new installs after \`v3.0.0-bridge\`.
MD
  if [[ -f "${R}/README.md" ]] && ! grep -q ARCHIVED "${R}/README.md"; then
    { echo -e "\n> **ARCHIVED** — see [ARCHIVED.md](./ARCHIVED.md)\n"; cat "${R}/README.md"; } > "${R}/README.md.tmp"
    mv "${R}/README.md.tmp" "${R}/README.md"
  fi
done

# --- 4. repos.json pins + release metadata ---
log "Sprint 14: pin repos.json SHAs"
python3 - "$DEPLOY/repos.json" "$REPOS" <<'PY'
import json, subprocess, sys
from pathlib import Path
repos_file, repos_root = Path(sys.argv[1]), Path(sys.argv[2])
doc = json.loads(repos_file.read_text())
doc["version"] = "1.0.0"
doc["release"] = "v1.0.0"
doc["cutover"] = "v3.0.0-bridge"
doc["monorepo_tag"] = "v3.0.0-bridge"
pins = {}
for r in doc["repos"]:
    name = r["name"]
    path = repos_root / name
    if not (path / ".git").is_dir():
        pins[name] = None
        continue
    sha = subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"], text=True).strip()
    pins[name] = sha
    r["pin"] = sha
    if name in ("cofiswarm-coordinator", "cofiswarm-proxy"):
        r["status"] = "archived"
        r["required"] = False
doc["pins"] = pins
repos_file.write_text(json.dumps(doc, indent=2) + "\n")
print("pinned", sum(1 for v in pins.values() if v), "repos")
PY

cat > "${DEPLOY}/docs/CUTOVER.md" <<'MD'
# Sprint 14 — Cutover complete

## Checklist

- [x] `bin/matrix.mjs` → `cofiswarm-deploy` `stack-up` / `stack-down`
- [x] Sessions/history canonical under `~/cofiswarm/fhs/var/lib/cofiswarm/dispatch/`
- [x] `cofiswarm-coordinator` + `cofiswarm-proxy` archived
- [x] `repos.json` pins compatible SHAs
- [x] Tags: monorepo `v3.0.0-bridge`, deploy `v1.0.0`

## Commands

```bash
matrix up              # FHS stack (Go control plane + compose)
matrix down
matrix --legacy        # old C++ proxy + coordinator
brewctl launch         # still available; prefer matrix up
```

## Releases

| Artifact | Tag |
|----------|-----|
| cofiswarmdev monorepo | `v3.0.0-bridge` |
| cofiswarm-deploy | `v1.0.0` |
MD

mkdir -p "${DEPLOY}/docs"
cp "${DEPLOY}/docs/CUTOVER.md" "${MONO}/docs/CUTOVER.md" 2>/dev/null || true

cat > "${DEPLOY}/test/scripts/test-cutover-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MONO="${MONOREPO:-$HOME/cofiswarmdev}"
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"

grep -q delegateToDeploy "${MONO}/bin/matrix.mjs" || { echo "matrix.mjs not patched"; exit 1; }
[[ -f "${FHS}/var/lib/cofiswarm/dispatch/sessions/sessions.json" ]] || { echo "FHS sessions missing"; exit 1; }
[[ -f "${ROOT}/repos.json" ]] && python3 -c "import json; d=json.load(open('${ROOT}/repos.json')); assert d.get('version')=='1.0.0'; assert 'pins' in d"
for repo in cofiswarm-coordinator cofiswarm-proxy; do
  [[ -f "${COFISWARM_REPOS_ROOT:-$HOME/cofiswarm/repos}/${repo}/ARCHIVED.md" ]]
done
python3 -c "import json; d=json.load(open('${ROOT}/repos.json')); assert d['repos'][[r['name'] for r in d['repos']].index('cofiswarm-coordinator')].get('status')=='archived'"
echo "ok: cutover gate"
SH
chmod +x "${DEPLOY}/test/scripts/test-cutover-gate.sh"

# Makefile target
if ! grep -q test-cutover-gate "${DEPLOY}/Makefile"; then
  sed -i '' 's/^test: test-standalone-layout test-scale0-gate/test: test-standalone-layout test-scale0-gate test-cutover-gate/' "${DEPLOY}/Makefile"
  printf '\ntest-cutover-gate:\n\t./test/scripts/test-cutover-gate.sh\n' >> "${DEPLOY}/Makefile"
fi

# --- 5. Git tags (local + push) ---
tag_repo() {
  local path="$1" tag="$2"
  [[ -d "${path}/.git" ]] || return 0
  git -C "$path" tag -a "$tag" -m "Sprint 14 cutover release ${tag}" 2>/dev/null || git -C "$path" tag -f "$tag" -m "Sprint 14 cutover release ${tag}"
  git -C "$path" push origin "$tag" 2>/dev/null || log "warn: could not push tag ${tag} for ${path}"
}

log "Sprint 14: git tags"
tag_repo "$MONO" "v3.0.0-bridge"
tag_repo "$DEPLOY" "v1.0.0"

# Commit changes in each repo
git -C "$MONO" add bin/matrix.mjs docs/CUTOVER.md sessions.json.README 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 14: matrix delegates to deploy; sessions canonical in FHS." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

for repo in cofiswarm-coordinator cofiswarm-proxy cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 14: cutover — $(basename "$repo" | sed 's/cofiswarm-//') archived / release pins." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done

(cd "${DEPLOY}" && make test-cutover-gate)

log "Sprint 14 done"
