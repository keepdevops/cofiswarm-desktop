#pragma once
// Bind, then announce, then serve, with the port held exclusively.
//
// httplib binds with SO_REUSEPORT by default, so a second coordinator or proxy
// on a taken port did not fail: both listened and the kernel handed requests to
// either one (proxy_configure_coordinator_startup.cpp kills by port to stop a
// stale coordinator answering that way). And listen() reported a failed bind
// only as `false`, which nobody checked, after the "ONLINE" line was printed.
// Here the socket gets SO_REUSEADDR only (a restart may still bind over
// TIME_WAIT connections), a taken port fails loudly with exit 1, and "ONLINE"
// is printed only once the port is held.

#include "httplib.h"

#include <netdb.h>
#include <sys/socket.h>
#include <unistd.h>

#include <chrono>
#include <iostream>
#include <string>
#include <thread>

namespace http_listen {

// SO_REUSEADDR without SO_REUSEPORT: rebinding after a restart works, sharing a
// port with a live listener does not.
inline void exclusive_socket_options(socket_t sock) {
    int yes = 1;
    if (setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&yes),
                   sizeof(yes)) != 0)
        std::cerr << "⚠️ [listen] setsockopt(SO_REUSEADDR) failed" << std::endl;
}

// Whether `host:port` can be bound right now with the options serve() uses.
// A throwaway socket, because a failed Server::bind_to_port decommissions the
// Server for good: retrying on it never succeeds, even once the port is free.
inline bool port_bindable(const std::string& host, int port) {
    addrinfo hints{};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags = AI_PASSIVE;
    addrinfo* res = nullptr;
    if (getaddrinfo(host.c_str(), std::to_string(port).c_str(), &hints, &res) != 0 || !res) {
        std::cerr << "⚠️ [listen] cannot resolve bind address " << host << std::endl;
        return false;
    }
    bool ok = false;
    const int fd = ::socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    if (fd >= 0) {
        exclusive_socket_options(fd);
        ok = ::bind(fd, res->ai_addr, res->ai_addrlen) == 0;
        ::close(fd);
    }
    freeaddrinfo(res);
    return ok;
}

// Returns the process exit code: 0 after a normal stop, 1 when the port cannot
// be bound or serving fails. A respawn can race the old process's exit, so a
// busy port is waited on for about `wait_ms` before giving up.
inline int serve(httplib::Server& svr, const std::string& host, int port,
                 const char* service, const std::string& online, int wait_ms = 3000) {
    svr.set_socket_options(exclusive_socket_options);
    constexpr int kStepMs = 250;
    for (int waited = 0; !port_bindable(host, port) && waited < wait_ms; waited += kStepMs) {
        if (waited == 0)
            std::cerr << "[" << service << "] " << host << ":" << port
                      << " is busy; waiting for it to free up" << std::endl;
        std::this_thread::sleep_for(std::chrono::milliseconds(kStepMs));
    }
    if (!svr.bind_to_port(host, port)) {
        std::cerr << "❌ [" << service << "] cannot listen on " << host << ":" << port
                  << " — another process holds it, or the address is not available. "
                  << "Find the holder with: lsof -nP -iTCP:" << port << " -sTCP:LISTEN"
                  << std::endl;
        return 1;
    }
    std::cout << online << std::endl;
    if (!svr.listen_after_bind()) {
        std::cerr << "❌ [" << service << "] stopped serving on " << host << ":" << port
                  << " after an accept error" << std::endl;
        return 1;
    }
    return 0;
}

}  // namespace http_listen
