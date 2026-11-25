#ifdef MATRIX_MLX_NATIVE_COORD
#include "coordinator_routes_mlx.h"
#include "coordinator_routes_mlx_internal.h"
#include "agent_client.h"
#include "agent_client_pool.h"
#include "agent_stream.h"
#include "coordinator_routes_architect_persist.h"
#include "coordinator_routes_architect_stream_parse.h"
#include "http_body.h"
#include "agent_inflight.h"
#include "mlx_memory_guard.h"  // MS-171: unified-memory pre-flight guard
#include "mlx_session_store.h"
#include "model_registry.h"   // MS-68 Phase 2a: unified registry (accounting + inproc)
#include "run_continuation.h"
#include "session_store.h"
#include "synthesis_budget.h"
#include "json.hpp"

#include <future>
#include <set>
#include <string>
#include <vector>

using json = nlohmann::json;

namespace {

// ── Active mode state (MS-137) ───────────────────────────────────────────────
// Fixed at flat: the route that changed it (/api/mlx/modes/active) had no caller and was removed.
const std::set<std::string> VALID_MLX_MODES = {"flat", "pipeline", "cascade"};

std::string read_mode() { return "flat"; }

// ── Response helpers ─────────────────────────────────────────────────────────
// Origin is set once on the server (coordinator.cpp set_default_headers).
void cors(httplib::Response&) {}

void err(httplib::Response& res, int status, const std::string& msg) {
    cors(res);
    res.status = status;
    res.set_content(json{{"error", msg}}.dump(), "application/json");
}

std::string trim(std::string s) {
    const auto ws = " \t\r\n";
    s.erase(0, s.find_first_not_of(ws));
    const auto last = s.find_last_not_of(ws);
    if (last != std::string::npos) s.erase(last + 1);
    else s.clear();
    return s;
}

}  // namespace

void register_coordinator_routes_mlx(httplib::Server& svr, CoordinatorState& st) {
    // ── POST /api/mlx/submit — flat broadcast, blocking (MS-133) ─────────────
    svr.Post("/api/mlx/submit", [&st](const httplib::Request& req,
                                      httplib::Response& res) {
        // Same checked read as /api/architect/stream: a wrong-typed field is a
        // 400 naming it, not an uncaught type_error (HTTP 500).
        const stream_parse::StreamRequest in = stream_parse::parse(req.body);
        if (!in.error.empty()) {
            std::cerr << "❌ [mlx/submit] refused: " << in.error << std::endl;
            err(res, 400, in.error);
            return;
        }
        const std::string prompt = trim(in.user_prompt);
        std::string session_id = trim(in.session_id);
        if (session_id.empty()) session_id = session_new_id("mlx");
        const double temperature = in.temperature;

        std::vector<Agent> mlx_agents;
        for (const auto& a : st.agents)
            if (a.engine == "mlx") mlx_agents.push_back(a);
        if (mlx_agents.empty()) { err(res, 503, "no MLX agents configured"); return; }

#ifdef MATRIX_MLX_INPROC
        // MS-171 Phase B: reclaim idle resident models under high pressure
        // before the hard guard rejects (auto-publishes eviction RSS events).
        if (mlx_mem_guard::pressure_exceeds(st.mlx_memory_guard_config))
            model_mem::ModelRegistry::instance().evict_idle(60);
#endif
        // MS-171: reject early if unified memory is below guard threshold.
        { const json mc = mlx_mem_guard::check(st.mlx_memory_guard_config);
          if (!mc.value("ok", true)) { err(res, 503, mc.value("error", "low memory")); return; } }

        // Track user message; evict stale sessions opportunistically
        mlx_sessions().cleanup_idle();
#ifdef MATRIX_MLX_INPROC
        // #297: reclaim resident in-process models idle past the cap (also fires
        // the model-evicted RSS event and sweeps idle prompt caches).
        model_mem::ModelRegistry::instance().evict_idle(model_mem::model_idle_secs());
#endif
        const SessionContinuation cont = continue_session(
            st, in.followup, session_id, prompt, in.context_policy);
        mlx_sessions().append_message(session_id, "user", prompt);

        std::map<std::string, std::string> outputs;
        const std::string result = mlx_routes::broadcast(mlx_agents, cont.prompt, outputs);
        mlx_sessions().append_message(session_id, "assistant", result);

        // MS-149: persist to global history + sessions (same path as architect routes)
        const std::string run_id = session_new_id("run");
        persist_stream_run(prompt, temperature, read_mode(), session_id, run_id, "",
                           outputs, st,
                           [](const std::string&, const std::string&) {},
                           json::object(), "", /*stopped=*/false, in.save_to_rag,
                           is_followup_run(cont, in.quality_pass));

        cors(res);
        json out = {{"result", result}, {"session_id", session_id}};
        if (const json rag = mlx_routes::recall_meta(in); !rag.is_null()) out["rag"] = rag;
        res.set_content(out.dump(), "application/json");
    });

    // ── POST /api/mlx/stream — SSE, mode-aware dispatch (MS-136 / MS-137) ────
    svr.Post("/api/mlx/stream", [&st](const httplib::Request& req,
                                      httplib::Response& res) {
        // Same checked read as /api/architect/stream: a wrong-typed field is a
        // 400 naming it, not an uncaught type_error (HTTP 500).
        const stream_parse::StreamRequest in = stream_parse::parse(req.body);
        if (!in.error.empty()) {
            std::cerr << "❌ [mlx/stream] refused: " << in.error << std::endl;
            err(res, 400, in.error);
            return;
        }
        const std::string prompt = trim(in.user_prompt);
        std::string session_id = trim(in.session_id);
        if (session_id.empty()) session_id = session_new_id("mlx");
        const double temperature = in.temperature;
        const std::string run_id = session_new_id("run");

        std::vector<Agent> mlx_agents;
        for (const auto& a : st.agents)
            if (a.engine == "mlx") mlx_agents.push_back(a);
        if (mlx_agents.empty()) { err(res, 503, "no MLX agents configured"); return; }

#ifdef MATRIX_MLX_INPROC
        // MS-171 Phase B: reclaim idle resident models under high pressure
        // before the hard guard rejects (auto-publishes eviction RSS events).
        if (mlx_mem_guard::pressure_exceeds(st.mlx_memory_guard_config))
            model_mem::ModelRegistry::instance().evict_idle(60);
#endif
        // MS-171: reject early if unified memory is below guard threshold.
        { const json mc = mlx_mem_guard::check(st.mlx_memory_guard_config);
          if (!mc.value("ok", true)) { err(res, 503, mc.value("error", "low memory")); return; } }

        // Track user message; evict stale sessions opportunistically
        mlx_sessions().cleanup_idle();
#ifdef MATRIX_MLX_INPROC
        // #297: reclaim resident in-process models idle past the cap (also fires
        // the model-evicted RSS event and sweeps idle prompt caches).
        model_mem::ModelRegistry::instance().evict_idle(model_mem::model_idle_secs());
#endif
        const SessionContinuation cont = continue_session(
            st, in.followup, session_id, prompt, in.context_policy);
        mlx_sessions().append_message(session_id, "user", prompt);

        const std::string mode = read_mode();  // snapshot before entering the stream

        res.set_header("X-Session-Id", session_id);
        res.set_header("Cache-Control", "no-cache");

        res.set_chunked_content_provider("text/event-stream",
            [mlx_agents, prompt, sent = cont.prompt, session_id, mode, temperature, run_id,
             save_to_rag = in.save_to_rag,
             followup = is_followup_run(cont, in.quality_pass), rag_meta = mlx_routes::recall_meta(in), &st]
            (size_t, httplib::DataSink& sink) -> bool {

            return mlx_routes::stream_dispatch(sink, mlx_agents, prompt, sent, session_id,
                                               mode, temperature, run_id, save_to_rag, followup, rag_meta, st);
        });
    });

    // ── GET /api/mlx/health — probe /v1/models per MLX port (MS-134) ────────
    svr.Get("/api/mlx/health", [&st](const httplib::Request&, httplib::Response& res) {
        json backends = json::object();
        bool all_ok = true;
        for (const auto& agent : st.agents) {
            if (agent.engine != "mlx") continue;
            // MS-148: use connection pool for keep-alive reuse across health checks
            auto cli_ptr = pool_checkout(agent.port, 2 /*read_timeout_secs*/);
            cli_ptr->set_connection_timeout(2);
            auto r = cli_ptr->Get("/v1/models");
            const bool ok = r && r->status == 200;
            if (ok) pool_checkin(agent.port, std::move(cli_ptr));
            if (!ok) all_ok = false;
            backends[agent.name] = {
                {"ok", ok},
                {"detail", (ok ? "port " : "port ") + std::to_string(agent.port)
                            + (ok ? " ok" : " unreachable")},
            };
        }
        cors(res);
        res.status = (backends.empty() || all_ok) ? 200 : 503;
        res.set_content(
            json{{"ok", backends.empty() || all_ok}, {"backends", backends}}.dump(),
            "application/json");
    });

    // ── GET /api/mlx/pressure — inflight counts + session count (MS-134) ─────
    svr.Get("/api/mlx/pressure", [&st](const httplib::Request&, httplib::Response& res) {
        json inflight = json::object();
        for (const auto& agent : st.agents) {
            if (agent.engine != "mlx") continue;
            const std::string k = std::to_string(agent.port);
            const int c = agent_inflight::get(agent.port);
            inflight[k] = inflight.contains(k) ? inflight[k].get<int>() + c : c;
        }
        json out = {{"inflight", inflight}, {"sessions", mlx_sessions().snapshot()}};
        // MS-68 Phase 2a: surface the unified registry snapshot — always on (not
        // just under INPROC). Accounting-only builds report an empty set; INPROC
        // builds report resident in-process models with usage counts.
        const json reg = model_mem::ModelRegistry::instance().snapshot();
        out["resident_models"] = reg["models"];
        out["resident_count"]  = reg["resident_count"];
#ifdef MATRIX_MLX_INPROC
        // MS-68 2c′-B: surface active prompt-cache session count (atomic, no GIL).
        out["prompt_cache_sessions"] = model_mem::prompt_cache_session_count();
#endif
        // MS-171: unified memory telemetry (null on non-Apple builds).
        const json mem = mlx_mem_guard::pressure_memory_section();
        if (!mem.is_null()) out["unified_memory"] = mem;
        cors(res);
        res.set_content(out.dump(), "application/json");
    });

    // ── GET /api/mlx/agents — MLX agent roster (MS-139) ─────────────────────
    svr.Get("/api/mlx/agents", [&st](const httplib::Request&, httplib::Response& res) {
        const json agents = mlx_routes::agents_json(st);
        cors(res);
        res.set_content(agents.dump(), "application/json");
    });

    // ── GET /api/mlx/modes — supported modes + active (MS-137) ───────────────
    svr.Get("/api/mlx/modes", [](const httplib::Request&, httplib::Response& res) {
        cors(res);
        res.set_content(
            json{{"modes",  json(VALID_MLX_MODES)},
                 {"active", read_mode()}}.dump(),
            "application/json");
    });

    // ── POST /api/mlx/session/clear — explicit session flush (MS-140) ────────
    svr.Post("/api/mlx/session/clear", [](const httplib::Request& req,
                                          httplib::Response& res) {
        json body;
        if (!http_body::parse_object(req, res, body, "mlx/session/clear")) return;

        // session_id must be a string; non-string type (e.g. integer) → 400
        if (body.contains("session_id") && !body["session_id"].is_string()
                                       && !body["session_id"].is_null()) {
            err(res, 400, "'session_id' must be a string");
            return;
        }
        const std::string session_id = trim(body.value("session_id", std::string("")));
        cors(res);
        if (!session_id.empty()) {
            const bool cleared = mlx_sessions().clear(session_id);
            res.set_content(
                json{{"cleared", cleared ? json::array({session_id})
                                         : json::array()}}.dump(),
                "application/json");
        } else {
            const int count = mlx_sessions().clear_all();
            res.set_content(json{{"cleared_count", count}}.dump(), "application/json");
        }
    });
}

#endif  // MATRIX_MLX_NATIVE_COORD
