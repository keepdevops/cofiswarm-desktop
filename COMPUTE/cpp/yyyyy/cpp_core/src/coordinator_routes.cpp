#include "coordinator_routes.h"
#include "coordinator_routes_internal.h"
#ifdef MATRIX_MLX_NATIVE_COORD
#include "coordinator_routes_mlx.h"
#endif
#include "coordinator_routes_token_budget.h"
#include "coordinator_routes_history_fork.h"
#include "coordinator_routes_history_update.h"
#include "coordinator_routes_lessons.h"
#include "coordinator_routes_lessons_list.h"
#include "coordinator_routes_outcome.h"
#include "coordinator_routes_session_export.h"

void register_coordinator_routes(httplib::Server& svr, CoordinatorState& st) {
    register_coordinator_routes_core(svr, st);
    register_coordinator_routes_modes(svr, st);
    register_coordinator_routes_health_agents(svr, st);
    register_coordinator_routes_agents_meta(svr, st);
    register_coordinator_routes_roster(svr, st);
    register_coordinator_routes_presets(svr, st);
    register_coordinator_routes_graphs(svr, st);
    register_coordinator_routes_dispatch(svr, st);
    register_coordinator_routes_architect_stream(svr, st);
    register_coordinator_routes_misc(svr, st);
    token_budget_routes::register_routes(svr, st);
    register_coordinator_routes_history_fork(svr, st);
    register_coordinator_routes_history_update(svr, st);
    register_coordinator_routes_outcome(svr, st);
    register_coordinator_routes_lessons(svr, st);
    register_coordinator_routes_lessons_list(svr, st);
    register_coordinator_routes_session_export(svr, st);
#ifdef MATRIX_MLX_NATIVE_COORD
    register_coordinator_routes_mlx(svr, st);
#endif
}
