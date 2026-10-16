# ccc_test

Repo-level tests that don't belong to a single component.

```bash
node --test ccc_test/launcher/*.test.mjs   # CLI launcher finds dist/ in npm + tarball layouts
python3 -m pytest ccc_test/catalog         # ccc_config/model-catalog.json schema + roster coverage
```

Component tests live with their code: `ccc_ui` (`npm test`), `licensing`
(`node --test licensing/*.test.mjs`), C++ (`ccc_scripts/yyyyy/build_cpp_tests.sh`).
