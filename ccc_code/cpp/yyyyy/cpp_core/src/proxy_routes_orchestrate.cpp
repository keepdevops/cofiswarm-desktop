#include "proxy_routes_orchestrate.h"
#include "http_body.h"
#include "matrix_env.h"
#include "json.hpp"
#include <iostream>

using json = nlohmann::json;

void register_proxy_orchestrate_routes(httplib::Server& svr) {
    auto cors = [](httplib::Response& res) {
        res.set_header("Access-Control-Allow-Origin", "*");
    };

    // SSE streaming passthrough for Python orchestration modes.
    // Pre-flight validates mode + prompt before committing to 200 + chunked.
    svr.Post("/api/orchestrate/stream", [cors](const httplib::Request& req, httplib::Response& res) {
        cors(res);
        res.set_header("Cache-Control", "no-cache");
        res.set_header("X-Accel-Buffering", "no");
        std::string req_body = req.body;
        try {
            json body;
            if (!http_body::parse_object(req, res, body, "orchestrate/stream")) return;
            if (body.value("mode", "").empty()) {
                res.status = 400;
                res.set_content(json{{"error", "'mode' required"}}.dump(), "application/json");
                return;
            }
            if (body.value("prompt", "").empty()) {
                res.status = 400;
                res.set_content(json{{"error", "'prompt' required"}}.dump(), "application/json");
                return;
            }
        } catch (const std::exception& e) {
            res.status = 400;
            res.set_content(json{{"error", e.what()}}.dump(), "application/json");
            return;
        }
        int port = g_env.python_coord_port;
        // The 200 + event-stream is committed before the sidecar answers, so a
        // sidecar refusal (memory guard 503, unknown mode 400) or an unreachable
        // sidecar must be re-expressed as an SSE `error` + `done`. Relaying the
        // raw body instead produced a 200 stream with no events, which the UI
        // read as an empty, successful run.
        res.set_chunked_content_provider("text/event-stream",
            [req_body, port](size_t, httplib::DataSink& sink) {
                httplib::Client py("127.0.0.1", port);
                py.set_connection_timeout(5);
                py.set_read_timeout(300);

                httplib::Request up;
                up.method = "POST";
                up.path = "/api/orchestrate/stream";
                up.set_header("Content-Type", "application/json");
                up.body = req_body;
                int upstream_status = 0;
                std::string upstream_error;
                up.response_handler = [&upstream_status](const httplib::Response& r) {
                    upstream_status = r.status;
                    return true;
                };
                up.content_receiver = [&](const char* data, size_t len, size_t, size_t) {
                    if (upstream_status == 200) return sink.write(data, len);
                    upstream_error.append(data, len);
                    return true;
                };
                httplib::Response upres;
                httplib::Error err = httplib::Error::Success;
                const bool sent = py.send(up, upres, err);

                if (!sent || upstream_status != 200) {
                    std::string reason;
                    if (!sent) {
                        reason = "orchestrate sidecar unreachable on 127.0.0.1:"
                               + std::to_string(port) + " (" + httplib::to_string(err) + ")";
                        std::cerr << "❌ [orchestrate/stream] " << reason << std::endl;
                    } else {
                        reason = upstream_error.empty()
                            ? "sidecar returned HTTP " + std::to_string(upstream_status)
                            : upstream_error;
                        std::cerr << "❌ [orchestrate/stream] sidecar returned HTTP "
                                  << upstream_status << ": " << upstream_error << std::endl;
                    }
                    const std::string frame =
                        "event: error\ndata: " + json{
                            {"agent_id", nullptr}, {"error", reason},
                            {"status", sent ? upstream_status : 502}}.dump()
                        + "\n\nevent: done\ndata: [DONE]\n\n";
                    sink.write(frame.data(), frame.size());
                }
                sink.done();
                return false;
            });
    });

    // Blocking JSON passthrough — returns full result once Python coord completes.
    svr.Post("/api/orchestrate", [cors](const httplib::Request& req, httplib::Response& res) {
        cors(res);
        try {
            json body;
            if (!http_body::parse_object(req, res, body, "orchestrate")) return;
            if (body.value("mode", "").empty()) {
                res.status = 400;
                res.set_content(json{{"error", "'mode' required"}}.dump(), "application/json");
                return;
            }
            httplib::Client py_coord("127.0.0.1", g_env.python_coord_port);
            py_coord.set_connection_timeout(5);
            py_coord.set_read_timeout(300);
            auto r = py_coord.Post("/api/orchestrate", req.body, "application/json");
            if (r) {
                res.status = r->status;
                std::string ct = r->get_header_value("Content-Type");
                res.set_content(r->body, ct.empty() ? "application/json" : ct.c_str());
            } else {
                res.status = 503;
                res.set_content(
                    json{{"error", "Python coordinator offline — run: brewctl launch"}}.dump(),
                    "application/json");
            }
        } catch (const std::exception& e) {
            std::cerr << "[/api/orchestrate] " << e.what() << "\n";
            res.status = 500;
            res.set_content(json{{"error", e.what()}}.dump(), "application/json");
        }
    });
}
