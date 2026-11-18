#include "agent_stream_pool.h"
#include "http_client_pool.h"

static HttpClientPool g_stream_pool(4);

std::unique_ptr<httplib::Client> stream_pool_checkout(int port, int read_timeout_secs) {
    return g_stream_pool.checkout(port, read_timeout_secs);
}

void stream_pool_checkin(int port, std::unique_ptr<httplib::Client> cli) {
    g_stream_pool.checkin(port, std::move(cli));
}
