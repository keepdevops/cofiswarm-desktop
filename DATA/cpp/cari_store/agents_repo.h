#pragma once
// AgentsRepo — per-agent definitions, DATA/config/agents/<name>.json, with an
// optional Markdown prompt file beside each (data layer, header-only).
//
//   "system_prompt_file": "architect.md"
//
// The .md file holds the prompt verbatim; one trailing newline is not part of
// it. load() returns the agent with "system_prompt" filled in and
// "system_prompt_file" removed, so consumers see the inline shape they always
// have. Naming both keys is an error. Mirrors DATA/cari_store/agents_repo.py.
// Imports nothing from UI / COMPUTE; json.hpp is vendored.

#include "json.hpp"

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <vector>

namespace cari_store {

class AgentsRepo {
public:
    using json = nlohmann::json;
    static constexpr const char* kPromptKey = "system_prompt";
    static constexpr const char* kPromptFileKey = "system_prompt_file";
    /// The agents directory inside a config directory (DATA/config/agents).
    static constexpr const char* kDirname = "agents";

    /// Every *.json agent in `dir`, sorted by filename, prompts inlined, as a
    /// JSON array. False (logged) if the directory is missing, unreadable or
    /// empty, or any one agent fails to load. Mirrors AgentsRepo.load_all().
    static bool load_all(const std::filesystem::path& dir, json& agents) {
        std::error_code ec;
        if (!std::filesystem::is_directory(dir, ec)) {
            std::cerr << "❌ agents directory missing: " << dir << std::endl;
            return false;
        }
        std::vector<std::filesystem::path> files;
        for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
            if (entry.is_regular_file() && entry.path().extension() == ".json")
                files.push_back(entry.path());
        }
        if (ec) {
            std::cerr << "❌ scanning " << dir << ": " << ec.message() << std::endl;
            return false;
        }
        if (files.empty()) {
            std::cerr << "❌ no *.json under " << dir << std::endl;
            return false;
        }
        std::sort(files.begin(), files.end());
        agents = json::array();
        for (const auto& p : files) {
            json one;
            if (!load(p, one)) return false;  // logs the reason
            agents.push_back(std::move(one));
        }
        return true;
    }

    /// One agent file, prompt inlined. False (logged) on any problem.
    static bool load(const std::filesystem::path& path, json& out) {
        std::ifstream in(path);
        if (!in.is_open()) {
            std::cerr << "❌ cannot open " << path << std::endl;
            return false;
        }
        try {
            out = json::parse(in);
        } catch (const std::exception& exc) {
            std::cerr << "❌ JSON parse failed for " << path << ": " << exc.what() << std::endl;
            return false;
        }
        if (!out.is_object()) {
            std::cerr << "❌ " << path << " is not a JSON object" << std::endl;
            return false;
        }
        return resolve(path, out);
    }

private:
    // A plain *.md filename: no separators, not hidden, not just ".md".
    static bool plain_md_name(const std::string& ref) {
        if (ref.size() <= 3 || ref.compare(ref.size() - 3, 3, ".md") != 0) return false;
        if (ref[0] == '.') return false;
        return ref.find_first_of("/\\") == std::string::npos && ref.find('\0') == std::string::npos;
    }

    static bool resolve(const std::filesystem::path& path, json& doc) {
        if (!doc.contains(kPromptFileKey)) return true;
        if (doc.contains(kPromptKey)) {
            std::cerr << "❌ " << path << " sets both " << kPromptKey << " and "
                      << kPromptFileKey << std::endl;
            return false;
        }
        const json& ref = doc[kPromptFileKey];
        if (!ref.is_string() || !plain_md_name(ref.get<std::string>())) {
            std::cerr << "❌ " << path << ": " << kPromptFileKey
                      << " must be a plain *.md filename" << std::endl;
            return false;
        }
        const auto md = path.parent_path() / ref.get<std::string>();
        std::ifstream in(md, std::ios::binary);
        if (!in.is_open()) {
            std::cerr << "❌ " << path << ": prompt file " << md << " does not exist" << std::endl;
            return false;
        }
        std::string text{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
        if (!text.empty() && text.back() == '\n') text.pop_back();
        doc.erase(kPromptFileKey);
        doc[kPromptKey] = std::move(text);
        return true;
    }
};

}  // namespace cari_store
