# Licensing tooling

- The runtime no longer enforces a licence. `resolveLicense()` is gone from `ccc_scripts/bin/cofiswarm-desktop.mjs`,
  the stack starts unconditionally, and `cofiswarm-desktop activate` is a no-op that says so.
- Cofiswarm Desktop is Apache-2.0 (`LICENSE.md`). `legal/LICENSE-SERVER.md` covers Cofiswarm Server only.
- Do not delete the signing tooling casually; it still works. `ccc_scripts/bin/license.mjs` is the single verify
  implementation, imported by `licensing/license.mjs` and `licensing/issue.mjs`.
- `licensing-server/` is split by layer, each standalone: `store.mjs` and `artifacts.mjs` (data),
  `licenses.mjs` (compute: takes its store and key), `app.mjs` + `success_page.mjs` (presentation:
  takes licensing, artifacts and a Stripe client). `server.mjs` is the only file that reads the
  environment, the key or a path. Its tests are local-only, in `TESTS/tooling/node/licensing/`.
- It is repo-side only. Nothing in the shipped app imports it, so it is excluded from the npm tarball
  (`!ccc_scripts/bin/license.mjs` in `files`) and `stage-dist.sh` does not copy it into `dist/`.
