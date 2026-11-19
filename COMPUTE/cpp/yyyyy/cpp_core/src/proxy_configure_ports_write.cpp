#include "proxy_stores.h"
#include "proxy_configure_ports.h"
#include "matrix_env.h"
#include "cari_store/swarm_config_repo.h"
#include "served_context.h"

#include <iostream>
#include <map>
#include <stdexcept>

bool proxy_configure_write_active_config(const nlohmann::json& agents,
                                         const std::map<int, PortGroup>& pgs,
                                         const std::string& proj,
                                         std::string& error_out) {
    try {
        nlohmann::json sc;
        const cari_store::SwarmConfigRepo& preferred = g_stores.coordinator_json;
        const cari_store::SwarmConfigRepo& legacy = g_stores.deployed;
        const cari_store::SwarmConfigRepo& source = preferred.exists() ? preferred : legacy;
        if (!source.exists())
            throw std::runtime_error("Cannot open " + preferred.path() + " or " + legacy.path());
        if (!source.read(sc))
            throw std::runtime_error("Cannot parse " + source.path());

        std::map<int, int> port_slots;
        for (const auto& kv2 : pgs)
            if (kv2.second.backend == "llama")
                port_slots[kv2.first] = (int)kv2.second.names.size();

        nlohmann::json agents_out = agents;
        for (size_t ai = 0; ai < agents_out.size(); ++ai) {
            auto& a = agents_out[ai];
            if (!a.is_object()) continue;
            std::string bk;
            if (a.contains("backend") && a["backend"].is_string() && !a["backend"].get<std::string>().empty())
                bk = a["backend"].get<std::string>();
            else if (a.contains("engine") && a["engine"].is_string())
                bk = a["engine"].get<std::string>();
            else
                bk = "llama";
            if (bk != "llama") continue;
            int p = a.contains("port") && a["port"].is_number_integer() ? a["port"].get<int>() : -1;
            auto it = port_slots.find(p);
            if (it == port_slots.end()) continue;
            int cur = a.contains("max_concurrency") && a["max_concurrency"].is_number_integer()
                      ? a["max_concurrency"].get<int>() : 0;
            if (cur == 0) a["max_concurrency"] = it->second;
        }
        // What each server really serves after the memory budget, for the
        // coordinator's prompt and synthesis sizing (served_context.h).
        std::map<int, int> served;
        for (const auto& [port, g] : pgs)
            served[port] = served_context::for_server(g.backend, g.context, g.ctx_cap);
        served_context::annotate(agents_out, served);
        nlohmann::json active = {{"agents", agents_out}, {"coordinator", sc["coordinator"]}, {"ui", sc["ui"]}};
        if (sc.contains("rag")) active["rag"] = sc["rag"];
        // Atomic (temp + rename): a crash mid-write cannot truncate the active config.
        if (!g_stores.active.write(active))
            throw std::runtime_error("Cannot write " + g_stores.active.path());
        return true;
    } catch (const std::exception& e) {
        std::cerr << "❌ [Configure] cannot write the active config: " << e.what() << std::endl;
        error_out = e.what();
        return false;
    }
}
