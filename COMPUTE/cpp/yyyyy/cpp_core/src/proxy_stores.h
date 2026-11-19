#pragma once
// ProxyStores: every data-layer repository the proxy uses, built once by
// matrix_env_init() from the project root and MATRIX_ACTIVE_CONFIG. Handlers
// read these instances and never construct a repository themselves, so the
// project layout is decided in one place (and a test can swap g_stores).

#include "cari_store/agent_logs_repo.h"
#include "cari_store/swarm_config_repo.h"

#include <string>

struct ProxyStores {
    /// swarm-config.json in the project root: the default profile.
    cari_store::SwarmConfigRepo deployed{""};
    /// <proj>/config/coordinator.json: preferred source for /api/configure.
    cari_store::SwarmConfigRepo coordinator_json{""};
    /// The config /api/configure last deployed (MATRIX_ACTIVE_CONFIG).
    cari_store::SwarmConfigRepo active{""};
    /// <proj>/agent_logs: engine and coordinator logs.
    cari_store::AgentLogsRepo agent_logs{""};
    /// <proj>/logs: launcher logs, read by /api/logs as a fallback.
    cari_store::AgentLogsRepo launcher_logs{""};

    static ProxyStores for_project(const std::string& proj, const std::string& active_config) {
        ProxyStores s;
        s.deployed = cari_store::SwarmConfigRepo::in_project(proj);
        s.coordinator_json = cari_store::SwarmConfigRepo(proj + "/config/coordinator.json");
        s.active = cari_store::SwarmConfigRepo(active_config);
        s.agent_logs = cari_store::AgentLogsRepo::in_project(proj);
        s.launcher_logs = cari_store::AgentLogsRepo::launcher_in_project(proj);
        return s;
    }
};

extern ProxyStores g_stores;
