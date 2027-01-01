# Cofiswarm Desktop

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-00ccff?style=flat-square)](LICENSE.md)
[![Platform: Apple Silicon and Linux](https://img.shields.io/badge/platform-Apple%20Silicon%20%7C%20Linux-8a8a99?style=flat-square)](INSTALL.md)
[![Website](https://img.shields.io/badge/website-GitHub%20Pages-00ccff?style=flat-square)](https://keepdevops.github.io/cofiswarm-desktop/)

Open source · Apache 2.0 · v2.1.4

**A private AI dev team that runs on your own machine.**

Cofiswarm Desktop is a local multi-agent workbench for LLMs. Give it one prompt and specialized agents collaborate on your Apple Silicon Mac or Linux box, side by side, in a pipeline, in a debate, or via a router, with a live graph of who is talking. No cloud account, no API bill, and no code leaving your machine.

- [Website](https://keepdevops.github.io/cofiswarm-desktop/)
- [Watch the demo](https://keepdevops.github.io/cofiswarm-desktop/#demo)

## Install

Step-by-step setup for each supported platform: **[INSTALL.md](INSTALL.md)**.

Quick path (downloads the latest release for your machine):

```bash
curl -fsSL https://raw.githubusercontent.com/keepdevops/cofiswarm-desktop/main/install.sh | bash
```

Or clone this repo and run `./install.sh` yourself.

## System requirements

| Platform | Arch | Notes |
|---|---|---|
| macOS 14+ | Apple Silicon (`arm64`) | Full support, including MLX |
| Linux | `x64`, `arm64` | C++ stack + llama.cpp; MLX is Apple Silicon only |

Not supported: Intel macOS, Windows, 32-bit targets.

Also needed to run a release tarball:

- Node.js ≥ 22 and npm ≥ 10
- Python ≥ 3.11 for orchestrate modes and RAG (optional; C++-only works without it)
- Docker for the optional pgvector RAG store
- Local GGUF (and on Mac, MLX) model files, plus `llama-server` where the tarball does not ship it

Details and platform-specific library notes are in [INSTALL.md](INSTALL.md).

## Benchmarks

One-machine numbers for this roster live on the [website benchmarks section](https://keepdevops.github.io/cofiswarm-desktop/#bench). They compare modes and backends on a single Mac or Linux host, not a cross-engine bake-off.

## License

Apache License 2.0. See [LICENSE.md](LICENSE.md) and [NOTICE](NOTICE).
