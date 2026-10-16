#ifdef MATRIX_MLX_EMBED
// Benchmark statistics for mlx_embed_generate.cpp (MS-153 / MS-160): process
// RSS, the warm steady-state median and the concurrency percentiles. Pure
// arithmetic plus one mach call; no Python.

#include "mlx_embed_generate.h"

#include <algorithm>
#include <mach/mach.h>
#include <vector>

namespace mlx_embed {

double current_rss_mb() {
    mach_task_basic_info info;
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    kern_return_t kr = task_info(mach_task_self(), MACH_TASK_BASIC_INFO,
                                 reinterpret_cast<task_info_t>(&info), &count);
    if (kr != KERN_SUCCESS) return 0.0;
    return static_cast<double>(info.resident_size) / (1024.0 * 1024.0);
}

double BenchResult::steady_state() const {
    if (iter_tok_s.size() < 2) return cold();
    // Median of the warm tail (drop iteration 0 — it pays cold-cache cost).
    std::vector<double> warm(iter_tok_s.begin() + 1, iter_tok_s.end());
    std::sort(warm.begin(), warm.end());
    const size_t n = warm.size();
    return (n % 2) ? warm[n / 2] : (warm[n / 2 - 1] + warm[n / 2]) / 2.0;
}

namespace {
double percentile(std::vector<double> v, double pct) {
    if (v.empty()) return 0.0;
    std::sort(v.begin(), v.end());
    const double rank = (pct / 100.0) * (v.size() - 1);
    const size_t lo = static_cast<size_t>(rank);
    const size_t hi = std::min(lo + 1, v.size() - 1);
    return v[lo] + (rank - lo) * (v[hi] - v[lo]);
}
}  // namespace

double ConcurrencyResult::per_stream_p50() const { return percentile(per_stream_tok_s, 50); }
double ConcurrencyResult::per_stream_p95() const { return percentile(per_stream_tok_s, 95); }

} // namespace mlx_embed

#endif // MATRIX_MLX_EMBED
