#!/bin/sh
# Run inside workspace-scanner before Ansible SSHes anywhere: put the Mac's
# ~/.ssh (mounted read-only at /ssh-host) where ssh looks, owned by root with
# private modes - ssh refuses keys owned by another uid, as a bind mount is.
# Regular top-level files only (keys, config, known_hosts): ~/.ssh can also hold
# agent sockets and other non-files that cannot be copied.
set -eu
[ -d /ssh-host ] || { echo "[ssh-setup] ERROR: ~/.ssh is not mounted at /ssh-host" >&2; exit 1; }
mkdir -p /root/.ssh
find /ssh-host -maxdepth 1 -type f -exec cp {} /root/.ssh/ \;
chmod 700 /root/.ssh
find /root/.ssh -type f -exec chmod 600 {} +
