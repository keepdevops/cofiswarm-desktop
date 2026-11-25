#include "session_store.h"
#include "session_store_text.h"
#include "session_store_context.h"
#include "cari_store/sessions_repo.h"

#include <atomic>
#include <chrono>
#include <sstream>

using json = nlohmann::json;

namespace {

long long epoch_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

const json* latest_run_for_session(const json& sessions, const std::string& session_id) {
    if (!sessions.is_object() || !sessions.contains(session_id)) return nullptr;
    const json& sess = sessions[session_id];
    if (!sess.contains("runs") || !sess["runs"].is_array() || sess["runs"].empty()) return nullptr;
    return &sess["runs"].back();
}

}  // namespace

std::string session_new_id(const std::string& prefix) {
    static std::atomic<unsigned long> counter{0};  // concurrent requests mint ids
    std::ostringstream os;
    os << prefix << "_" << epoch_ms() << "_" << std::hex << ++counter;
    return os.str();
}

// Persistence lives in the data layer (DATA/cpp/cari_store). Both calls
// log their own failures; the coordinator keeps running on an empty store.
void session_load(json& sessions, const cari_store::SessionsRepo& repo) {
    repo.load(sessions);
}

void session_save(const json& sessions, const cari_store::SessionsRepo& repo) {
    repo.save(sessions);
}

SessionContinuation session_build_continuation(
        const json& sessions,
        const std::string& session_id,
        const std::string& followup,
        const json& context_policy) {
    const json* prev = latest_run_for_session(sessions, session_id);
    if (!prev) {
        SessionContinuation out;
        out.prompt = followup;
        out.compaction = {{"used", false}, {"reason", "session_not_found"}};
        return out;
    }
    SessionContinuation out = session_ctx::build(sessions, session_id, followup, context_policy, prev);
    out.continued = true;
    return out;
}

void session_append_run(json& sessions,
                        const std::string& session_id,
                        const json& run) {
    const long long now = epoch_ms();
    json& sess = sessions[session_id];
    if (!sess.is_object()) sess = json::object();
    sess["id"] = session_id;
    if (!sess.contains("created_at")) sess["created_at"] = now;
    sess["updated_at"] = now;
    if (!sess.contains("runs") || !sess["runs"].is_array()) sess["runs"] = json::array();
    sess["runs"].push_back(run);
}
