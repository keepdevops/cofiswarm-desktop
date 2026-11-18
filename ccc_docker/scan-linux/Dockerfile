# A Linux install of Cofiswarm Desktop, built the way a customer builds one
# (ccc_scripts/install-linux.sh), for the payload scan to inventory. Never run as
# a service: cofiswarm-ansible-scan.sh starts it idle, Ansible inventories it
# (scan_payload.yml, linux_targets), and the wrapper removes it.
#
# CPU-only (--no-cuda): there is no GPU in the build, so CUDA libraries are
# covered by scanning a real host instead (linux_hosts.ini).
#
# The build context is the checkout's tracked files (the wrapper streams them as
# a tar), so nothing untracked or gitignored - tests, dist/, node_modules - gets in.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
# What a stock server already has and the installer assumes: TLS roots, curl +
# git for nvm and the llama.cpp clone, python3 for the inventory script.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git python3 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src

# Layer A - system packages, Node (nvm) and llama.cpp. Depends only on the
# installer scripts, so editing application code does not rebuild llama.cpp.
# llama.cpp is the commit pinned in llama-patches/llama-ref, patched, exactly
# as on a customer box.
COPY ccc_scripts/install-linux*.sh ccc_scripts/llama-pin.sh ccc_scripts/
COPY ccc_scripts/llama-patches/ ccc_scripts/llama-patches/
COPY DATA/config/stack-defaults.json DATA/config/
RUN bash ccc_scripts/install-linux.sh --yes --no-build --no-python --no-cuda

# Layer B - the application: npm install + the C++ coordinator and proxy.
COPY . .
RUN bash ccc_scripts/install-linux.sh --yes --no-python --no-cuda --no-llama

CMD ["sleep", "infinity"]
