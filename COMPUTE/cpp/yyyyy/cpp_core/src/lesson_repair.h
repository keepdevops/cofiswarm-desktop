#pragma once
// The retry loop of the startup repair (lesson_sync::repair). The coordinator may
// start before the RAG sidecar listens, so what was not sent is tried again after
// each delay in kDelays (about a minute in all). Each failed try is logged; after the
// last one it gives up, loudly. Pure apart from the log: the caller supplies the
// attempt (run on the lesson worker) and the wait (which a shutdown cuts short).

#include <chrono>
#include <functional>
#include <iostream>
#include <string>
#include <vector>

namespace lesson_repair {

using ms = std::chrono::milliseconds;

// Waited before each try: the first goes at once.
inline const std::vector<ms> kDelays = {ms(0), ms(5000), ms(10000), ms(15000), ms(30000)};

struct Attempt {
    std::vector<std::string> left;  // run ids not sent
    std::string why;                // the first failure, for the log
};

/** Try until nothing is left, the delays run out, or `wait` returns false (stop).
 *  Returns what was never sent. */
inline std::vector<std::string> run(std::vector<std::string> pending,
                                    const std::function<Attempt(const std::vector<std::string>&)>& attempt,
                                    const std::function<bool(ms)>& wait,
                                    const std::vector<ms>& delays = kDelays) {
    for (size_t i = 0; i < delays.size() && !pending.empty(); ++i) {
        if (!wait(delays[i])) {
            std::cerr << "❌ [lessons] repair stopped at shutdown: " << pending.size()
                      << " run(s) not re-sent" << std::endl;
            return pending;
        }
        Attempt a = attempt(pending);
        if (a.left.empty()) {
            if (i > 0) std::cout << "[lessons] repair: sent on try " << i + 1 << std::endl;
            return {};
        }
        pending = std::move(a.left);
        if (i + 1 < delays.size())
            std::cerr << "❌ [lessons] repair try " << i + 1 << " of " << delays.size() << ": " << pending.size()
                      << " run(s) not re-sent (" << a.why << "); retrying in "
                      << delays[i + 1].count() / 1000 << " s" << std::endl;
        else
            std::cerr << "❌ [lessons] repair gave up after " << delays.size() << " tries: " << pending.size()
                      << " run(s) not re-sent (" << a.why << "); they are re-sent at the next start"
                      << std::endl;
    }
    return pending;
}

}  // namespace lesson_repair
