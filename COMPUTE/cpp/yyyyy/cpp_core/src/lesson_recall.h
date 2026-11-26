#pragma once
// Lessons from earlier accepted runs, recalled in front of a prompt. The RAG
// sidecar owns them (POST /lessons/search); this asks it once per run, within
// 2 s, and renders what fits as quoted reference text. Never throws: a failure is
// logged, and the run goes on without lessons and with a reason.

#include <cstddef>
#include <string>
#include <vector>

namespace lesson_recall {

struct Lesson {
    std::string run_id;  // the accepted run the lesson was taken from
    std::string text;
    double distance = 0.0;
};

struct Result {
    std::string block;                 // empty when no lesson is used
    std::vector<std::string> run_ids;  // the lessons in the block, in order
    std::string reason;                // why none were used; empty for none asked or none matched
};

// Maximum cosine distance of a lesson to the prompt; the same as
// orchestrate/lessons_recall.py's MAX_DISTANCE.
constexpr double kMaxDistance = 0.25;  // measured 2026-11-25, MLX bge-base: rephrasings ≤ 0.19, other tasks' lessons ≥ 0.34
constexpr int kTopK = 3;
constexpr size_t kMaxChars = 1200;
constexpr int kTimeoutMs = 2000;  // the whole search call
constexpr const char* kHeading = "Lessons from earlier accepted runs. Use only if relevant:";
constexpr const char* kUnavailable = "Lessons are unavailable";
constexpr const char* kFollowup = "Lessons are not recalled for a follow-up or a quality pass";

/** The block for `lessons`, at most max_chars bytes: whole lessons that do not fit
 *  are dropped (logged), never cut; blank ones are skipped. Empty when none are used.
 *  kept, if given, gets the run ids of the lessons in it; too_big, the lessons
 *  dropped for size. */
std::string render(const std::vector<Lesson>& lessons, size_t max_chars = kMaxChars,
                   std::vector<std::string>* kept = nullptr, size_t* too_big = nullptr);

/** The sidecar's /lessons/search on loopback (RAG_INGEST_PORT). */
std::string search_url();

/** Search for `query` and render what fits in max_chars. The reason is kNoRoom only
 *  when a lesson was dropped for size, kUnavailable when the answer or every lesson
 *  in it was malformed, and empty when nothing usable matched. */
Result recall(const std::string& query, size_t max_chars = kMaxChars,
              const std::string& url = search_url());

struct Ask {
    bool use_lessons = false;
    bool followup = false;      // "make it shorter" finds nothing worth reading
    bool quality_pass = false;
    bool nobody = false;        // no agent on the roster gets recalled text
    size_t room = 0;            // recall_cap::max_chars for the recipients
};

/** What one run gets. No call unless it asked, is not a follow-up or quality pass,
 *  has a recipient and has room; each of those but the first is a reason. */
Result for_run(const Ask& ask, const std::string& query, const std::string& url = search_url());

}  // namespace lesson_recall
