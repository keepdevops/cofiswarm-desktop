#pragma once

// Coordinator process state and persistence paths. HTTP: coordinator_routes_*.cpp.
// JSON shape checks at startup: config/coordinator_config_validate.h

#include "agent.h"
#include "agent_contract.h"
#include "context_gate.h"
#include "kv_auto_clear.h"
#include "lesson_state.h"
#include "mlx_memory_guard.h"
#include "token_budget_hierarchy.h"
#include "json.hpp"
#include "swarm_config_store.h"
#include "cari_store/history_repo.h"
#include "cari_store/sessions_repo.h"

#include <map>
#include <mutex>
#include <string>
#include <vector>

using json = nlohmann::json;

/// Owns coordinator process state previously scattered as statics in coordinator.cpp.
struct CoordinatorState {
    std::vector<Agent> agents;
    std::vector<json> history;
    std::mutex history_mutex;
    // Repositories are built once by coordinator_set_state_paths and injected
    // into every load/save below; nothing else constructs them.
    cari_store::HistoryRepo history_repo{cari_store::HistoryRepo::kFilename};

    json sessions = json::object();
    std::mutex sessions_mutex;
    cari_store::SessionsRepo sessions_repo{cari_store::SessionsRepo::kFilename};

    json modes_config = json::object();
    std::mutex modes_config_mutex;

    json presets = json::object();
    std::mutex presets_mutex;

    std::string config_path_global;
    std::string source_config_path_global;
    // Built from the two paths above by coordinator_set_state_paths.
    cari_store::SwarmConfigRepo active_config_repo{""};
    cari_store::SwarmConfigRepo source_config_repo{""};  // empty path: no mirror
    cari_store::PresetsRepo presets_repo{cari_store::PresetsRepo::kDirname};

    /// Root JSON loaded at startup (used for optional response-cache block).
    json startup_config;

    /// Hierarchical token budget (global → mode → agent).
    BudgetHierarchy token_budget_hierarchy;
    /// When true, dispatch returns HTTP 429 if the session ledger is in overrun.
    bool reject_on_overrun = false;
    /// Per-dispatch contract ledger (reset each run, guarded by contract_mutex).
    ContractLedger contract_ledger;

    // Distillation app integration
    std::string distillation_push_url;
    double      distillation_quality_threshold = 0.6;

    // Supervisor policy engine
    bool       supervisor_enabled = false;

    context_gate::Config  context_gate_config;
    kv_auto_clear::Config kv_auto_clear_config;
    kv_auto_clear::State  kv_auto_clear_state;
    std::mutex            kv_auto_clear_mutex;
    mlx_mem_guard::Config mlx_memory_guard_config;

    /// Lesson writes, epochs and the sidecar worker. Declared last, so the worker
    /// stops before the history its jobs read is destroyed.
    lesson_sync::State lessons;

    SwarmStores swarm_stores() const {
        return SwarmStores{active_config_repo, source_config_repo, presets_repo};
    }
};

void coordinator_load_history(CoordinatorState& st);
/// False when the file was not written (logged); throws when an entry cannot be
/// serialised. Memory is unchanged either way (coordinator_history_save.h undoes it).
bool coordinator_save_history(CoordinatorState& st);
void coordinator_load_sessions(CoordinatorState& st);
void coordinator_save_sessions(CoordinatorState& st);

/// Caller must hold `st.modes_config_mutex` (same contract as legacy persist).
bool coordinator_persist_modes_locked(CoordinatorState& st);
