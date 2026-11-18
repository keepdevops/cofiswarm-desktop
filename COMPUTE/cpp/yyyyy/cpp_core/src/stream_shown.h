#pragma once
// What each agent showed on screen during a streaming run, rebuilt from the
// token and error events the stream sends. Its stored work (`outputs`) leaves out
// engine refusals and time-budget notices on purpose, so later agents never read
// them as work; this keeps them for the history entry, so a reopened run shows
// what the user saw. Thread-safe: parallel agents report through one stream.

#include "json.hpp"

#include <iostream>
#include <map>
#include <mutex>
#include <string>

class ShownText {
public:
    void observe(const std::string& event, const std::string& data_json) {
        if (event != "token" && event != "error") return;
        const nlohmann::json d = nlohmann::json::parse(data_json, nullptr, /*allow_exceptions=*/false);
        if (!d.is_object() || !d.contains("agent") || !d["agent"].is_string()) {
            std::cerr << "[stream] shown text: unreadable " << event << " event skipped" << std::endl;
            return;
        }
        const std::string key = event == "token" ? "delta" : "error";
        if (!d.contains(key) || !d[key].is_string()) return;
        std::string text = d[key].get<std::string>();
        std::lock_guard<std::mutex> lk(mu_);
        std::string& shown = text_[d["agent"].get<std::string>()];
        if (event == "error") text = (shown.empty() ? "" : "\n") + std::string("Error: ") + text;
        shown += text;
    }

    /** Agent -> shown text, for each agent whose screen text is not its stored work. */
    nlohmann::json differing(const std::map<std::string, std::string>& outputs) const {
        nlohmann::json out = nlohmann::json::object();
        std::lock_guard<std::mutex> lk(mu_);
        for (const auto& [agent, text] : text_) {
            const auto it = outputs.find(agent);
            if (it == outputs.end() || it->second != text) out[agent] = text;
        }
        return out;
    }

private:
    mutable std::mutex mu_;
    std::map<std::string, std::string> text_;
};
