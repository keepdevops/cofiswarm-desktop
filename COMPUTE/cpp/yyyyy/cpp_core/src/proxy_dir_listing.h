#pragma once
// Short directory listing for model pre-flight errors.

#include <dirent.h>
#include <string>

inline std::string dir_listing(const std::string& dir_path) {
    DIR* d = opendir(dir_path.c_str());
    if (!d) return "(unable to list)";
    std::string out;
    struct dirent* ent;
    int n = 0;
    while ((ent = readdir(d)) != nullptr && n < 8) {
        std::string name(ent->d_name);
        if (name == "." || name == "..") continue;
        if (!out.empty()) out += ", ";
        out += name;
        ++n;
    }
    closedir(d);
    return out.empty() ? "(empty)" : out;
}
