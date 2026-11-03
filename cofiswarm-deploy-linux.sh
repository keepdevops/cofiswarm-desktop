#!/bin/bash
# Ship one commit of Cofiswarm Desktop to the Linux boxes in linux_hosts.ini and
# install it side by side (deploy_linux.yml):
#   1. `git archive` the commit into build_reports/deploy/ (tracked files only:
#      no tests, dist/, node_modules or local config)
#   2. in workspace-scanner: Ansible copies it over SSH, builds it on the box
#      with install-linux.sh, and relinks <release_root>/current when it worked
#
#   ./cofiswarm-deploy-linux.sh [--ref COMMIT] [ansible-playbook args...]
#     --ref COMMIT   what to ship (default HEAD; uncommitted changes never ship)
#   e.g. -l rtx3080              one host only
#        -e redeploy=true        rebuild a release that is already there
#        -e fix_llama_version=true   rebuild a shallow-clone llama.cpp ("b1")
#
# Ansible asks for your sudo password on the box once (-K); see deploy_linux.yml
# for exactly what it is used for. The running stack on the box is not touched.
set -euo pipefail
cd "$(dirname "$0")"

ref=HEAD
playbook_args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) ref="${2:?--ref needs a commit}"; shift ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) playbook_args+=("$1") ;;
  esac
  shift
done

die() { echo "[deploy] ERROR: $*" >&2; exit 1; }
[ -f linux_hosts.ini ] || die "no linux_hosts.ini - copy linux_hosts.example.ini and list your box(es)."
sha=$(git rev-parse --verify --quiet "$ref^{commit}") || die "'$ref' is not a commit in this repo."
if [ "$ref" = HEAD ] && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "[deploy] note: uncommitted changes are NOT shipped - deploying commit ${sha:0:12} as committed." >&2
fi

# The sudo password prompt needs a terminal, unless the become password is
# supplied another way (e.g. -e ansible_become_password=... for a test box).
become_args=(--ask-become-pass)
case " ${playbook_args[*]-} " in *ansible_become_pass*) become_args=() ;; esac
tty_flag=""
if [ -t 0 ]; then tty_flag="-it"
elif [ ${#become_args[@]} -gt 0 ]; then die "run this from a terminal: it asks for your sudo password on the box."
fi

mkdir -p build_reports/deploy
tarball="build_reports/deploy/cofiswarm-desktop-${sha:0:12}.tar.gz"
if [ ! -s "$tarball" ]; then
  echo "[deploy] packing ${sha:0:12} -> $tarball" >&2
  git archive --format=tar.gz --prefix="${sha:0:12}/" -o "$tarball" "$sha" \
    || die "git archive of ${sha:0:12} failed."
fi

if ! docker image inspect workspace-scanner >/dev/null 2>&1; then
  echo "[deploy] building workspace-scanner image" >&2
  docker build -t workspace-scanner ccc_docker/scanner
fi

# ccc_scripts/deploy/ssh_setup.sh puts ~/.ssh where ssh will accept it.
ssh_setup='sh /workspace/ccc_scripts/deploy/ssh_setup.sh'
docker run --rm $tty_flag \
  -v "$(pwd)":/workspace \
  -v "$HOME/.ssh":/ssh-host:ro \
  workspace-scanner -c "$ssh_setup && ansible-playbook -i linux_hosts.ini deploy_linux.yml \
    -e release_sha=$sha -e release_tarball=/workspace/$tarball\
${become_args[@]+$(printf ' %q' "${become_args[@]}")}${playbook_args[@]+$(printf ' %q' "${playbook_args[@]}")}"
