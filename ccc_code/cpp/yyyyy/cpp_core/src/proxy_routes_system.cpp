#include "proxy_routes_system.h"
#include "matrix_env.h"
#include "proxy_mlx_restart.h"
#include "proxy_sse_error.h"
#include "json.hpp"
#include "httplib.h"

#include <iostream>
#include <string>

using json = nlohmann::json;

void register_proxy_system_routes(httplib::Server& svr, const std::string& proj_root) {
    auto cors = [](httplib::Response& res) {
        res.set_header("Access-Control-Allow-Origin", "*");
    };

    svr.Get("/api/swarm/status", [&cors](const httplib::Request&, httplib::Response& res) {
        cors(res);
        try {
            httplib::Client coord("127.0.0.1", g_env.coordinator_port);
            coord.set_connection_timeout(2);
            coord.set_read_timeout(5);
            auto health = coord.Get("/api/health");
            if (!health || health->status != 200) {
                res.set_content(json{{"online", false}, {"agents", 0}}.dump(), "application/json");
                return;
            }
            auto agents_r = coord.Get("/api/agents");
            int agent_count = 0;
            if (agents_r && agents_r->status == 200) {
                try { agent_count = (int)json::parse(agents_r->body).size(); }
                catch (const std::exception& e) { std::cerr << "[swarm/status] /api/agents reply unreadable: " << e.what() << "\n"; }
            }
            res.set_content(json{{"online", true}, {"agents", agent_count}}.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[swarm/status] " << e.what() << "\n";
            res.set_content(json{{"online", false}, {"agents", 0}}.dump(), "application/json");
        }
    });

    // NOTE: the old POST /api/inference/vllm/start route was removed — it shelled
    // out to scripts/start_vllm_servers.sh (which doesn't exist) with hardcoded
    // ports. vLLM is launched through the normal /api/configure spawn path.

    svr.Post("/api/clear-cache", [&cors, proj_root](const httplib::Request&, httplib::Response& res) {
        cors(res);
        json result;
        try {
            // mlx_lm.server cannot clear its prompt cache over HTTP; restart
            // our MLX servers in place (proxy_mlx_restart.h). They used to be
            // killed here and left down.
            result["mlx"] = proxy_restart_mlx_servers(proj_root);

            httplib::Client coord("127.0.0.1", g_env.coordinator_port);
            coord.set_connection_timeout(5);
            coord.set_read_timeout(10);
            auto r = coord.Post("/api/clear-cache", "", "application/json");

            result["llama"] = (r && r->status == 200)
                ? json::parse(r->body)
                : json("coordinator offline");

            res.set_content(result.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[clear-cache] " << e.what() << "\n";
            res.status = 500;
            res.set_content(json{{"error", e.what()}}.dump(), "application/json");
        }
    });

    // SSE must be forwarded as it arrives. The catch-all below reads the whole
    // coordinator body first, which holds every token until the agent finishes.
    auto sse = [&cors](const httplib::Request& req, httplib::Response& res) {
        cors(res);
        res.set_header("Cache-Control", "no-cache");
        res.set_header("X-Accel-Buffering", "no");
        const std::string path = req.path;
        const std::string req_body = req.body;
        const int port = g_env.coordinator_port;
        res.set_chunked_content_provider("text/event-stream",
            [path, req_body, port](size_t, httplib::DataSink& sink) {
                httplib::Client coord("127.0.0.1", port);
                coord.set_connection_timeout(5);
                coord.set_read_timeout(300);
                // Learn the status before the body: a refusal is buffered and sent
                // as one error event instead of a line the UI's reader skips.
                int status = 0;
                std::string refused_body;
                httplib::Request creq;
                creq.method = "POST";
                creq.path = path;
                creq.body = req_body;
                creq.set_header("Content-Type", "application/json");
                creq.response_handler = [&status](const httplib::Response& cres) {
                    status = cres.status;
                    return true;
                };
                creq.content_receiver = [&](const char* data, size_t len, uint64_t, uint64_t) {
                    if (status == 200) return sink.write(data, len);
                    if (refused_body.size() < 4096) refused_body.append(data, len);
                    return true;
                };
                auto r = coord.send(creq);
                if (!r && r.error() == httplib::Error::Canceled) {
                    // Our receiver returned false: the browser went away (reload,
                    // closed tab), not the coordinator. Nobody is left to tell.
                    std::cerr << "[sse] " << path << " browser disconnected; stream closed\n";
                } else if (!r) {
                    const bool silent = r.error() == httplib::Error::Read
                                     || r.error() == httplib::Error::Timeout;
                    std::cerr << "[sse] " << path << " coordinator "
                              << (silent ? "stopped sending" : "unreachable") << ": "
                              << httplib::to_string(r.error()) << "\n";
                    const std::string err = silent
                        ? "event: error\ndata: {\"error\":\"The coordinator sent nothing for 300 s, "
                          "so the stream was closed. The run may still finish; check Prompt History.\"}\n\n"
                        : "event: error\ndata: {\"error\":\"Coordinator offline\"}\n\n";
                    sink.write(err.data(), err.size());
                } else if (r->status != 200) {
                    std::cerr << "[sse] " << path << " coordinator status "
                              << r->status << ": " << refused_body.substr(0, 300) << "\n";
                    const std::string err = proxy_sse::error_frame(r->status, refused_body);
                    sink.write(err.data(), err.size());
                }
                sink.done();
                return true;
            });
    };
    svr.Post("/api/architect/stream", sse);
    svr.Post("/api/mlx/stream", sse);

    // Catch-all forward to coordinator
    auto fwd = [&cors](const httplib::Request& req, httplib::Response& res) {
        cors(res);
        httplib::Client coord("127.0.0.1", g_env.coordinator_port);
        coord.set_connection_timeout(5);
        coord.set_read_timeout(300);
        // Forward the request target exactly as the browser sent it. req.path is
        // already decoded, so a name holding "?", "#" or "%" (a graph called
        // "a?b" arrives as /api/graphs/a%3Fb) was re-sent as /api/graphs/a?b and
        // the coordinator saved it as "a". The raw target comes from a parsed
        // request line, so it holds no CR/LF and needs no re-encoding.
        coord.set_path_encode(false);
        const std::string& target = req.target.empty() ? req.path : req.target;
        httplib::Result r;
        if (req.method == "POST" || req.method == "PUT") {
            std::string ct = req.get_header_value("Content-Type");
            const char* mime = ct.empty() ? "application/json" : ct.c_str();
            r = (req.method == "POST")
                ? coord.Post(target.c_str(), req.body, mime)
                : coord.Put (target.c_str(), req.body, mime);
        } else if (req.method == "DELETE") {
            r = coord.Delete(target.c_str());
        } else {
            r = coord.Get(target.c_str());
        }
        if (r) {
            res.status = r->status;
            // Forward coordinator headers. Skip httplib-managed headers and CORS
            // headers the proxy already sets (avoid duplicate Access-Control-* values
            // which browsers reject).
            static const std::vector<std::string> SKIP_HEADERS = {
                "content-length", "transfer-encoding", "connection",
                "access-control-allow-origin", "access-control-allow-methods",
                "access-control-allow-headers"
            };
            for (const auto& [k, v] : r->headers) {
                std::string lk = k;
                for (auto& c : lk) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
                bool skip = false;
                for (const auto& s : SKIP_HEADERS) { if (lk == s) { skip = true; break; } }
                if (!skip) res.set_header(k.c_str(), v.c_str());
            }
            std::string ct = r->get_header_value("Content-Type");
            res.set_content(r->body, ct.empty() ? "application/json" : ct.c_str());
        } else {
            res.status = 503;
            res.set_content(
                "{\"error\":\"Coordinator offline. Deploy a swarm configuration first.\"}",
                "application/json");
        }
    };
    svr.Get   (R"(.*)", fwd);
    svr.Post  (R"(.*)", fwd);
    svr.Put   (R"(.*)", fwd);
    svr.Delete(R"(.*)", fwd);
}
