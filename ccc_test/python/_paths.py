"""Named roots for the Python tests, so no test does parents[N] arithmetic.

The suite moved from ccc_code/cpp/yyyyy/tests/ to ccc_test/python/, which
changed every Path(__file__).parents[N] in it. Anchoring on names instead
means a test reads the tree it means, wherever the tests live.
"""
from pathlib import Path

TESTS = Path(__file__).resolve().parent      # ccc_test/python
REPO = TESTS.parents[1]                       # repo root
YYYYY = REPO / "ccc_code" / "cpp" / "yyyyy"   # C++ tree: cpp_core/, built binaries
CCC_INF = REPO / "ccc_inf"
SCRIPTS = REPO / "ccc_scripts"
