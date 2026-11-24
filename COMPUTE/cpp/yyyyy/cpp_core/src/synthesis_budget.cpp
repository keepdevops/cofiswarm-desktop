#include "synthesis_budget.h"
#include "synthesis_budget_assemble.h"

#include <algorithm>
#include <cstdlib>
#include <string>
#include <vector>
#include <iostream>

namespace synthesis_budget {

size_t effective_max_prompt_chars(const Agent* synthesizer) {
    if (const char* e = std::getenv("MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS")) {
        try {
            unsigned v = static_cast<unsigned>(std::stoul(e));
            if (v >= 256 && v <= 262144) return static_cast<size_t>(v) * 4;
        } catch (const std::exception& ex) {
            // Not a number at all; the out-of-range warning below covers it too.
            std::cerr << "⚠️ [synthesis] MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS: " << ex.what() << std::endl;
        }
        static bool warned = false;  // read on every synthesis; say it once
        if (!warned) {
            warned = true;
            std::cerr << "⚠️ [synthesis] ignoring MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS=" << e
                      << " (expected a whole number from 256 to 262144)" << std::endl;
        }
    }
    return slot_prompt_chars(synthesizer);
}

size_t slot_prompt_chars(const Agent* synthesizer) {
    if (synthesizer && synthesizer->context_window >= 512) {
        unsigned ctx = static_cast<unsigned>(synthesizer->context_window);
        unsigned mt = static_cast<unsigned>(std::max(1, synthesizer->max_tokens));
        const unsigned reserve = 768u;
        if (ctx <= mt + reserve + 64u) return 256u * 4u;
        unsigned avail = ctx - mt - reserve;
        avail = std::max(256u, std::min(avail, 262144u));
        return static_cast<size_t>(avail) * 4u;
    }
    return static_cast<size_t>(1400u) * 4u;
}

// "--- <label> N (<agent>) ---" before each contribution, then fit the whole
// prompt to the synthesizer's window.
static std::string fit_numbered(const std::string& prefix,
                                const std::vector<std::pair<std::string, std::string>>& parts,
                                const char* label, const std::string& footer,
                                const Agent* synthesizer) {
    std::vector<std::string> headers;
    std::vector<std::string> bodies;
    int n = 0;
    for (const auto& pr : parts) {
        headers.push_back("\n--- " + std::string(label) + " " + std::to_string(++n) + " ("
                          + pr.first + ") ---\n");
        bodies.push_back(pr.second);
    }
    return assemble_fit(prefix, headers, bodies, footer,
                        effective_max_prompt_chars(synthesizer));
}

std::string build_pipeline_synthesis_prompt(
    const std::string& user_prompt,
    const std::vector<std::pair<std::string, std::string>>& stages_in_order,
    const Agent* synthesizer) {
    const std::string footer =
        "\n\nProduce ONE consolidated answer that integrates the "
        "above contributions. Resolve contradictions, drop redundancy, "
        "and keep only the strongest material. Do not enumerate the "
        "stages — write the final answer directly.";
    std::string prefix = "Original user request:\n<<<\n";
    prefix += user_prompt;
    prefix += "\n>>>\n\nThe following agents produced staged outputs:\n";

    return fit_numbered(prefix, stages_in_order, "Stage", footer, synthesizer);
}

std::string build_cascade_synthesis_prompt(
    const std::string& user_prompt,
    const std::vector<std::pair<std::string, std::string>>& responses_in_order,
    const Agent* synthesizer) {
    const std::string footer =
        "\n\nProduce ONE consolidated answer that integrates the "
        "above contributions. Resolve contradictions, drop redundancy, "
        "and keep only the strongest material. Do not enumerate the "
        "responders — write the final answer directly.";
    std::string prefix = "Original user request:\n<<<\n";
    prefix += user_prompt;
    prefix += "\n>>>\n\nThe following agents responded in parallel:\n";

    return fit_numbered(prefix, responses_in_order, "Response", footer, synthesizer);
}

std::string build_stream_synthesis_prompt(
    const std::string& user_prompt,
    const std::vector<std::pair<std::string, std::string>>& contributors_in_order,
    const Agent* synthesizer) {
    const std::string footer =
        "\n\nProduce ONE consolidated answer that integrates the "
        "above contributions. Resolve contradictions, drop redundancy. "
        "Write the final answer directly.";
    std::string prefix = "Original user request:\n<<<\n";
    prefix += user_prompt;
    prefix += "\n>>>\n\nThe following agents contributed:\n";

    std::vector<std::string> headers;
    std::vector<std::string> bodies;
    int n = 0;
    for (const auto& pr : contributors_in_order) {
        ++n;
        std::string hdr = "\n--- " + std::to_string(n) + " (" + pr.first + ") ---\n";
        headers.push_back(hdr);
        bodies.push_back(pr.second);
    }
    return assemble_fit(prefix, headers, bodies, footer,
                        effective_max_prompt_chars(synthesizer));
}

}  // namespace synthesis_budget
