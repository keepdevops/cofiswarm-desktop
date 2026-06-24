# Reorg shim: orchestration/backends now live under ccc_inf/. Keep their
# top-level import names working for the whole test suite.
import os, sys
_ROOT = os.path.dirname(__file__)
for _p in ("ccc_inf", "ccc_code/cpp/yyyyy/tests"):
    _ap = os.path.join(_ROOT, _p)
    if _ap not in sys.path:
        sys.path.insert(0, _ap)
