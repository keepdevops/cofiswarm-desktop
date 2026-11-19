#pragma once
// Can the matrix-vllm PyTorch build drive this GPU? The proxy's pre-flight for
// a vLLM server, so a UI Launch is refused up front the way `brewctl up` is
// (COMPUTE/orchestration/lifecycle/vllm_arch.py; keep the two in step).
//
// A card newer than the build (sm_120 on a cu121 wheel) otherwise fails only
// once the engine starts, as an opaque CUDA error after minutes of loading.
// Covered: the exact sm_XY, an sm_X<Y of the same major, or a compute_Z PTX at
// or below the card. Every failure is logged and returned, never thrown.

#include <functional>
#include <string>
#include <vector>

namespace vllm_arch {

#ifdef __APPLE__
inline constexpr bool kIsApple = true;   // vLLM never runs on macOS
#else
inline constexpr bool kIsApple = false;
#endif

/** Runs `python -c <probe>`; puts stdout+stderr in `out`; returns the exit
 *  code, or -1 when it could not run at all. */
using Runner = std::function<int(const std::string& python, std::string& out)>;

bool covered(int major, int minor, const std::vector<std::string>& archs);

/** "" when the build covers the card, else one line saying what to do. */
std::string problem(const std::string& python, const Runner& run);

/** problem(), remembering a success per interpreter. A failure is re-probed
 *  on the next launch, so a reinstalled env needs no proxy restart. */
std::string problem_cached(const std::string& python, const Runner& run);
void reset_cache();

/** The pre-flight call: "" on macOS (vLLM never runs there), else problem_cached. */
std::string preflight(const std::string& python, const Runner& run, bool is_apple);

/** The real runner (popen, 60 s timeout on Linux). */
int popen_runner(const std::string& python, std::string& out);

}  // namespace vllm_arch
