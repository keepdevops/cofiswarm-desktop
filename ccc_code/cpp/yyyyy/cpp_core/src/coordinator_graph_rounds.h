#pragma once
#include <algorithm>

// Upper bound on graph-mode feedback rounds. Each round re-runs every node, so
// an unbounded value can occupy the swarm for hours. The UI enforces the same
// limit (MAX_ROUNDS in coordinatorTopology.js).
inline constexpr int kMaxGraphRounds = 10;

inline int clamp_graph_rounds(int rounds) {
    return std::clamp(rounds, 1, kMaxGraphRounds);
}
