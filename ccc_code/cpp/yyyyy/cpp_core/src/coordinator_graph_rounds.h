#pragma once

// Upper bound on graph-mode feedback rounds. Each round re-runs every node, so
// an unbounded value can occupy the swarm for hours. The UI enforces the same
// limit (MAX_ROUNDS in coordinatorTopology.js). Clamp request and config values
// with json_kind::clamped(v, 1, kMaxGraphRounds), which never wraps.
inline constexpr int kMaxGraphRounds = 10;
