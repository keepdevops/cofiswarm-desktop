# Licensing tooling

- The runtime no longer enforces a licence. `resolveLicense()` is gone from `ccc_scripts/bin/cofiswarm-desktop.mjs`,
  the stack starts unconditionally, and `cofiswarm-desktop activate` is a no-op that says so.
- Cofiswarm Desktop is Apache-2.0 (`LICENSE.md`). `legal/LICENSE-SERVER.md` covers Cofiswarm Server only.
- Do not delete the signing tooling casually; it still works. `ccc_scripts/bin/license.mjs` is the single verify
  implementation, imported by `licensing/license.mjs`, `licensing/issue.mjs` and `licensing-server/smoke.mjs`.
- It is repo-side only. Nothing in the shipped app imports it, so it is excluded from the npm tarball
  (`!ccc_scripts/bin/license.mjs` in `files`) and `stage-dist.sh` does not copy it into `dist/`.
