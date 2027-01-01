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

One command:

```bash
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash
```

That detects your OS/arch, installs missing prerequisites (asks once before sudo), downloads the release, a small default GGUF, and llama-server, then sets up a launcher. Details and flags: **[INSTALL.md](INSTALL.md)**.

```bash
# non-interactive
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --yes

# uninstall
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --uninstall
```

## System requirements

| Platform | Arch | Notes |
|---|---|---|
| macOS 14+ | Apple Silicon (`arm64`) | Full support, including MLX. Release asset: `cofiswarm-desktop-darwin-arm64-dist.tar.gz`. |
| Linux | `x64` | Release asset published. |
| Linux | `arm64` | Supported by the installer when a matching release asset is published. |

Not supported: Intel macOS, Windows, 32-bit targets.

The installer reuses Node, Python, Docker, and `llama-server` when they are already on PATH. If Homebrew exists but is not writable, it skips brew and falls back to official Node and ggml-org llama-server downloads. Python and Docker are optional; missing ones warn and continue.

## Benchmarks

One-machine numbers for this roster live on the [website benchmarks section](https://keepdevops.github.io/cofiswarm-desktop/#bench). They compare modes and backends on a single Mac or Linux host, not a cross-engine bake-off.

## License

Apache License 2.0. See [LICENSE.md](LICENSE.md) and [NOTICE](NOTICE).
