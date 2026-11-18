#pragma once
#include <functional>
#include <iostream>
#include <string>
#include <vector>
#include <cstring>
#include <cerrno>
#include <thread>
#include <fcntl.h>
#include <unistd.h>
#include <spawn.h>
#include <sys/wait.h>
#if defined(__APPLE__)
#include <crt_externs.h>
#else
// POSIX global, defined by libc. Declared at global scope (not inside the
// namespace, where `extern char** environ;` would bind to spawn_detach::environ
// and fail to link) so it resolves to ::environ.
extern char** environ;
#endif

namespace spawn_detach {

inline char** environ_ptr() {
#if defined(__APPLE__)
    return *_NSGetEnviron();
#else
    return environ;
#endif
}

inline std::string join_names(const std::vector<std::string>& v) {
    std::string r;
    for (size_t i = 0; i < v.size(); ++i) { if (i) r += ", "; r += v[i]; }
    return r;
}

// Block until this one child exits, then log why. Waiting on the specific pid
// (never -1, never SIGCHLD=SIG_IGN) keeps it from stealing exit statuses that
// other code waits for, such as the convert jobs' waitpid(j.pid, WNOHANG).
// Without this, every exited server/coordinator stays a zombie under the proxy.
// on_exit (optional) runs on this thread after the exit is logged — the only
// way to observe it, since a second waitpid on the pid would race this one.
inline void reap_in_background(pid_t pid, const std::string& bin,
                               std::function<void(pid_t)> on_exit = {}) {
    std::thread([pid, bin, on_exit] {
        int status = 0;
        pid_t r;
        do { r = waitpid(pid, &status, 0); } while (r == -1 && errno == EINTR);
        if (r == -1) {
            std::cerr << "[spawn] waitpid(" << pid << ") for " << bin << ": " << strerror(errno) << "\n";
        } else if (WIFEXITED(status)) {
            std::cerr << "[spawn] " << bin << " (pid " << pid << ") exited with code "
                      << WEXITSTATUS(status) << "\n";
        } else if (WIFSIGNALED(status)) {
            std::cerr << "[spawn] " << bin << " (pid " << pid << ") killed by signal "
                      << WTERMSIG(status) << " (" << strsignal(WTERMSIG(status)) << ")\n";
        }
        if (r != -1 && on_exit) on_exit(pid);
    }).detach();
}

// Returns the child's pid, or -1 if the spawn failed. The child is reaped
// automatically when it exits; callers must not waitpid() on it themselves.
inline pid_t spawn_detached(const std::string& bin,
                            const std::vector<std::string>& args,
                            const std::string& log_path,
                            bool use_path_search = false,
                            std::function<void(pid_t)> on_exit = {})
{
    int fd = open(log_path.c_str(), O_WRONLY | O_CREAT | O_APPEND, 0644);
    if (fd < 0) fd = open("/dev/null", O_WRONLY);

    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addclose(&fa, STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&fa, fd, STDOUT_FILENO);
    posix_spawn_file_actions_adddup2(&fa, fd, STDERR_FILENO);

    posix_spawnattr_t attr;
    posix_spawnattr_init(&attr);
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSID);

    std::vector<char*> argv_ptrs;
    argv_ptrs.push_back(const_cast<char*>(bin.c_str()));
    for (const auto& a : args) argv_ptrs.push_back(const_cast<char*>(a.c_str()));
    argv_ptrs.push_back(nullptr);

    pid_t pid = -1;
    int rc = use_path_search
        ? posix_spawnp(&pid, bin.c_str(), &fa, &attr, argv_ptrs.data(), environ_ptr())
        : posix_spawn (&pid, bin.c_str(), &fa, &attr, argv_ptrs.data(), environ_ptr());
    if (rc != 0) {
        std::cerr << "[spawn] " << bin << ": " << strerror(rc) << "\n";
        pid = -1;
    } else {
        reap_in_background(pid, bin, std::move(on_exit));
    }

    posix_spawn_file_actions_destroy(&fa);
    posix_spawnattr_destroy(&attr);
    close(fd);
    return pid;
}

} // namespace spawn_detach
