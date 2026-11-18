# third_party

Bundled single-header libraries, shared by the compute layer (`COMPUTE`) and the
data layer (`DATA/cpp`). They live outside both so neither layer depends on
the other's tree. Each build adds this directory to the include path: CMake
(`MATRIX_THIRD_PARTY_INC`), `build_cpp_binaries.sh` (`TP_INC`) and
the local test runners (`TESTS/*/cpp/run.sh`). Sources include them as `"json.hpp"` and `"httplib.h"`.

| File | Library | Version | License |
|---|---|---|---|
| `json.hpp` | [nlohmann/json](https://github.com/nlohmann/json) | 3.11.3 | MIT (notice in the file) |
| `httplib.h` | [cpp-httplib](https://github.com/yhirose/cpp-httplib) | 0.64.0 | MIT (notice in the file) |

Update one by replacing the file with the upstream release header, unmodified,
then rebuild (`npm run build:bin`) and run the C++ tests.
