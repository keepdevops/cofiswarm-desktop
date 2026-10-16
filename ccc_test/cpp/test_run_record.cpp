// One run recorder for streaming and non-streaming runs (coordinator_run_record.h)
// and one bookkeeping-key rule (run_entry_keys.h).
//
// The bug this guards: the streaming writer stored its whole history entry as the
// session run's "agents", so follow-up context listed `prompt`, `_run_id`,
// `_session_id` and `_mode` as "Other previous agent notes".

#include "coordinator_run_record.h"
#include "session_store.h"

#include <cassert>
#include <iostream>
#include <string>

using nlohmann::json;

static RunRecord stream_run() {
    RunRecord r;
    r.agents = {{"architect", "use a ring buffer"}, {"reviewer", "looks fine"}};
    r.prompt = "design a queue";
    r.temperature = 0.3;
    r.timestamp_ms = 1000;
    r.session_id = "sess-1";
    r.run_id = "run-1";
    r.session_mode = "flat";
    r.entry_mode = "flat";
    return r;
}

static void test_key_rule() {
    for (const char* k : {"prompt", "temperature", "timestamp", "_mode", "_final", "_meta",
                          "_run_id", "_session_id", "_orchestrate", ""})
        assert(is_entry_bookkeeping_key(k));
    for (const char* k : {"architect", "reviewer", "programmer"})
        assert(!is_entry_bookkeeping_key(k));
    json e = {{"architect", "a"}, {"prompt", "p"}, {"_run_id", "r"}, {"tester", 7}};
    assert((entry_agent_outputs(e) == json{{"architect", "a"}}));
}

static void test_stream_session_run_holds_only_agents() {
    const json run = run_session_record(stream_run());
    assert((run["agents"] == json{{"architect", "use a ring buffer"}, {"reviewer", "looks fine"}}));
    assert(run["prompt"] == "design a queue" && run["mode"] == "flat" && run["run_id"] == "run-1");
    assert(!run.contains("final"));  // the streaming path never recorded one
    const json entry = run_history_entry(stream_run());
    assert(entry["architect"] == "use a ring buffer" && entry["prompt"] == "design a queue");
    assert(entry["_mode"] == "flat" && entry["_run_id"] == "run-1" && entry["_session_id"] == "sess-1");
    assert(!entry.contains("_final") && !entry.contains("_meta"));
}

static void test_dispatch_extras_and_optional_fields() {
    RunRecord r = stream_run();
    r.entry_mode = nullptr;  // envelope without "mode": no _mode in history
    r.final = "FINAL";
    r.meta = {{"excluded", json::array()}};
    r.session_extra = {{"followup", true}, {"final", "FINAL"}, {"compaction", {{"used", true}}}};
    const json entry = run_history_entry(r);
    assert(!entry.contains("_mode") && entry["_final"] == "FINAL" && entry["_meta"].is_object());
    const json run = run_session_record(r);
    assert(run["followup"] == true && run["final"] == "FINAL" && run["compaction"]["used"] == true);
    assert((run["agents"] == json{{"architect", "use a ring buffer"}, {"reviewer", "looks fine"}}));
}

static void test_followup_ignores_bookkeeping_in_runs_already_saved() {
    // Shape of the polluted runs on disk: agents == the whole history entry.
    json polluted = run_history_entry(stream_run());
    json sessions;
    session_append_run(sessions, "sess-1", {{"run_id", "run-1"}, {"prompt", "design a queue"},
                                            {"mode", "flat"}, {"agents", polluted}});
    const SessionContinuation c = session_build_continuation(
        sessions, "sess-1", "make it lock-free", json::object());
    for (const char* leaked : {"- prompt:", "- _run_id:", "- _session_id:", "- _mode:", "- temperature"}) {
        if (c.prompt.find(leaked) != std::string::npos) std::cerr << "leaked " << leaked << "\n" << c.prompt;
        assert(c.prompt.find(leaked) == std::string::npos);
    }
    assert(c.prompt.find("- reviewer: looks fine") != std::string::npos);  // real notes stay
}

int main() {
    test_key_rule();
    test_stream_session_run_holds_only_agents();
    test_dispatch_extras_and_optional_fields();
    test_followup_ignores_bookkeeping_in_runs_already_saved();
    std::cout << "test_run_record: all assertions passed\n";
    return 0;
}
