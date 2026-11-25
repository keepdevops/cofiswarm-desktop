#pragma once
// The prompt a run is answered with, for every route that takes a follow-up, and
// whether the run may not stand alone (history "_followup").

#include "coordinator_context.h"
#include "session_store.h"

#include <mutex>
#include <string>

/** PROMPT as the models get it: with the session's earlier run when FOLLOWUP asks for it. */
inline SessionContinuation continue_session(CoordinatorState& st, bool followup,
                                            const std::string& session_id, const std::string& prompt,
                                            const nlohmann::json& context_policy) {
    if (!followup) {
        SessionContinuation alone;
        alone.prompt = prompt;
        return alone;
    }
    std::lock_guard<std::mutex> lock(st.sessions_mutex);
    return session_build_continuation(st.sessions, session_id, prompt, context_policy);
}

/** Answered with earlier context, or with a prompt rewritten for a quality pass. A
 *  follow-up whose context was dropped for lack of room (session_store_context.h) is
 *  included: its prompt may still refer back. One of a session with no run was
 *  answered from its prompt alone: not marked. */
inline bool is_followup_run(const SessionContinuation& cont, bool quality_pass) {
    return cont.continued || quality_pass;
}
