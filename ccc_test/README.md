# ccc_test

Every test outside the React app lives here. The UI's Jest tests stay beside
their components in `ccc_ui/src/` (CRA only discovers tests under `src/`).

| Dir | What | Run (from the repo root) |
|---|---|---|
| `python/` | coordinator/proxy integration, modes, RAG, MLX routes, lifecycle, bench | `python3 -m pytest ccc_test/python` |
| `cpp/` | C++ unit tests and the `mlx_*_probe` tools | `bash ccc_scripts/yyyyy/build_cpp_tests.sh`, then run each `ccc_code/cpp/yyyyy/test_*` |
| `catalog/` | `ccc_config/model-catalog.json` schema + roster coverage | `python3 -m pytest ccc_test/catalog` |
| `launcher/` | `cofiswarm-desktop` finds `dist/` in npm and tarball layouts | `node --test ccc_test/launcher/*.test.mjs` |
| `licensing/` | licence signing / verification (`licensing/license.mjs`) | `node --test ccc_test/licensing/*.test.mjs` |
| UI | Jest, in `ccc_ui/src/**/*.test.js` | `npm test` |

`bash ccc_test/python/run.sh [pytest args]` runs the Python suite after
building the coordinator if it is missing. pytest must be installed in the
interpreter `python3` resolves to (`environment.yml` lists it for `vllm-env`).

Python tests locate the tree through `python/_paths.py` (`REPO`, `YYYYY`,
`CCC_INF`, `SCRIPTS`, `TESTS`), never `Path(__file__).parents[N]` — the suite
moved here from `ccc_code/cpp/yyyyy/tests/`, and every `parents[N]` broke.

Tests that need a live stack or hardware skip with a reason instead of
failing: e.g. the MLX chaos tests skip when no MLX agents are configured.
