#pragma once
// Idle httplib clients keyed by port. The request pool and the stream pool
// are two instances of this class.

#include "httplib.h"

#include <deque>
#include <map>
#include <memory>
#include <mutex>

class HttpClientPool {
public:
    explicit HttpClientPool(int max_idle) : max_idle_(max_idle) {}

    std::unique_ptr<httplib::Client> checkout(int port, int read_timeout_secs) {
        {
            std::lock_guard<std::mutex> lk(map_mu_);
            if (!pools_.count(port))
                pools_[port] = std::make_unique<PortClients>();
        }
        PortClients* pc = pools_[port].get();
        {
            std::lock_guard<std::mutex> lk(pc->mu);
            if (!pc->idle.empty()) {
                auto cli = std::move(pc->idle.front());
                pc->idle.pop_front();
                cli->set_read_timeout(read_timeout_secs);
                return cli;
            }
        }
        auto cli = std::make_unique<httplib::Client>("127.0.0.1", port);
        cli->set_keep_alive(true);
        cli->set_connection_timeout(5);
        cli->set_read_timeout(read_timeout_secs);
        return cli;
    }

    void checkin(int port, std::unique_ptr<httplib::Client> cli) {
        std::lock_guard<std::mutex> lk(map_mu_);
        auto it = pools_.find(port);
        if (it == pools_.end()) return;
        PortClients* pc = it->second.get();
        std::lock_guard<std::mutex> pc_lk(pc->mu);
        if ((int)pc->idle.size() < max_idle_)
            pc->idle.push_back(std::move(cli));
    }

private:
    struct PortClients {
        std::deque<std::unique_ptr<httplib::Client>> idle;
        std::mutex mu;
    };

    int max_idle_;
    std::map<int, std::unique_ptr<PortClients>> pools_;
    std::mutex map_mu_;
};
