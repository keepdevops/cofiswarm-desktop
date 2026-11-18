#pragma once
// POST /api/configure/plan: what /api/configure WOULD deploy, with no side effects.
//
// Runs the same steps as handle_configure up to its first side effect: field
// checks, port grouping (with the live swarm's port affinity), the memory
// budget, and the incremental diff. It spawns, kills and writes nothing, does
// not take the configure in-flight gate, and the budget runs with logging off,
// so the UI can call it on every launch without filling proxy.log.
//
// The UI uses the answer for everything it used to predict itself: which agents
// share a server, the server's port (the real one, not a guess from 8080), and
// what a launch will keep, start or stop.

#include "proxy_configure.h"

#include <string>

/// 200 {status:"plan", servers:[...], stop:[ports]}; the same 400 / 422 bodies
/// as /api/configure for a roster it would reject. Never changes state.
ConfigureResult proxy_configure_plan(const json& request_body, const std::string& project_root);
