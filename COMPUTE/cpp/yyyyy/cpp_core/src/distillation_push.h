#pragma once
// POST a JSONL payload to the distillation app (coordinator.distillation.push_url).
// Air-gapped: the target is a local http://host:port endpoint.

#include "httplib.h"
#include <string>

namespace distillation_push {

/// Send JSONL to target_url via POST. Returns HTTP status code, or -1 on error.
inline int post_jsonl(const std::string& target_url,
                       const std::string& jsonl) {
    // Parse host + port from url (http://host:port)
    std::string url = target_url;
    if (url.rfind("http://", 0) == 0) url = url.substr(7);
    std::string host;
    int port = 80;
    auto colon = url.find(':');
    auto slash  = url.find('/');
    if (colon != std::string::npos && (slash == std::string::npos || colon < slash)) {
        host = url.substr(0, colon);
        std::string rest = url.substr(colon + 1);
        port = std::stoi(rest.substr(0, rest.find('/')));
    } else {
        host = (slash != std::string::npos) ? url.substr(0, slash) : url;
    }
    std::string path = (slash != std::string::npos) ? url.substr(slash) : "/";

    httplib::Client cli(host, port);
    cli.set_connection_timeout(5);
    cli.set_read_timeout(30);
    auto res = cli.Post(path, jsonl, "application/x-ndjson");
    return res ? res->status : -1;
}

} // namespace distillation_push
