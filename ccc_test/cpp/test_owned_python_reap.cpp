// Shutdown, clear-cache and configure must kill only the Python servers and
// port listeners THIS proxy spawned.
//
// `pkill -f mlx_lm.server` also killed MLX servers other tools started and a
// user's own mlx_lm runs, and configure's `lsof -ti:PORT | xargs kill -9` killed
// clients connected to the port as well as any foreign server on it. Ours carry
// `python -X matrix_owner=<MATRIX_SLOTS_DIR>` (proxy_reap::owner_marker_args).
//
// Stand-ins: `sh -c 'sleep …; :' python3 <fake argv>` for the pkill cases, and
// real python listeners on ephemeral ports for the port kill.

#include "proxy_reap.h"

#include <cassert>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <string>
#include <unistd.h>

static std::string g_tag;

static void fake(const std::string& argv) {
    std::string cmd = "sh -c 'sleep 60; :' python3 " + argv + " --alias " + g_tag + " &";
    assert(std::system(cmd.c_str()) == 0);
}

static bool alive(const std::string& needle) {
    std::string cmd = "pgrep -f -- '" + needle + ".*--alias " + g_tag + "' >/dev/null";
    return std::system(cmd.c_str()) == 0;
}

static const char* SERVE =
    "import socket,sys\n"
    "s=socket.socket(); s.bind(('127.0.0.1',0)); s.listen()\n"
    "open(sys.argv[1],'w').write(str(s.getsockname()[1]))\n"
    "c=[]\n"
    "while True: c.append(s.accept())\n";

// Start a real listener; `prefix` goes before -c (the owner marker, or nothing).
static int listener(const std::string& prefix, const std::string& port_file) {
    std::string cmd = "python3 " + prefix + " -c \"" + SERVE + "\" " + port_file +
                      " --alias " + g_tag + " &";
    assert(std::system(cmd.c_str()) == 0);
    for (int i = 0; i < 50; ++i) {
        std::ifstream f(port_file);
        int port = 0;
        if (f >> port && port > 0) return port;
        usleep(100 * 1000);
    }
    assert(false && "listener never wrote its port");
    return 0;
}

static bool listening(int port) {
    std::string cmd = "lsof -nP -t -iTCP:" + std::to_string(port) + " -sTCP:LISTEN >/dev/null";
    return std::system(cmd.c_str()) == 0;
}

int main() {
    g_tag = "pyreap-test-" + std::to_string(getpid());
    const std::string slots = "/tmp/matrix-slots." + g_tag;
    const std::string mark = "-X matrix_owner=" + slots;

    // Marker shape: two argv entries the interpreter accepts and ignores.
    auto m = proxy_reap::owner_marker_args(slots);
    assert(m.size() == 2 && m[0] == "-X" && m[1] == "matrix_owner=" + slots);

    // --- clear-cache: only OUR mlx_lm servers ---
    fake(mark + " -m mlx_lm server --port 0");          // ours, mlx
    fake(mark + " -m vllm.entrypoints.openai.api_server --port 0");  // ours, vllm
    fake("-m mlx_lm server --port 0");                  // another tool's / user's own
    fake("-X matrix_owner=" + slots + "2 -m mlx_lm server --port 0");  // lookalike dir
    usleep(300 * 1000);
    assert(alive(mark + " -m mlx_lm"));

    std::system(proxy_reap::owned_python_reap_cmd(slots, "mlx_lm").c_str());
    usleep(300 * 1000);
    assert(!alive(mark + " -m mlx_lm") && "our mlx_lm server must be reaped");
    assert(alive(mark + " -m vllm") && "the mlx_lm filter must leave our vllm alone");
    assert(alive("python3 -m mlx_lm") && "an unmarked mlx_lm server must survive");
    assert(alive(slots + "2 -m mlx_lm") && "a different slots dir must survive");

    // --- shutdown: every marked server, still nothing else ---
    std::system(proxy_reap::owned_python_reap_cmd(slots).c_str());
    usleep(300 * 1000);
    assert(!alive(mark + " -m vllm") && "our vllm server must be reaped");
    assert(alive("python3 -m mlx_lm") && "an unmarked mlx_lm server must survive");
    std::system(("pkill -f -- '--alias " + g_tag + "'").c_str());

    // --- configure port kill: our listener only; clients and foreign survive ---
    const std::string dir = "/tmp/" + g_tag;
    std::system(("mkdir -p " + dir).c_str());
    const int ours = listener(mark, dir + "/ours");
    const int foreign = listener("", dir + "/foreign");
    std::string client = "python3 -c \"import socket,time,sys; "
        "c=socket.create_connection(('127.0.0.1'," + std::to_string(ours) + ")); "
        "time.sleep(60)\" client --alias " + g_tag + " &";
    assert(std::system(client.c_str()) == 0);
    usleep(500 * 1000);
    assert(listening(ours) && listening(foreign));

    std::system(proxy_reap::owned_port_kill_cmd({ours, foreign}, slots).c_str());
    usleep(500 * 1000);
    const bool ours_up = listening(ours);
    const bool foreign_up = listening(foreign);
    const bool client_up = alive("client");
    std::system(("pkill -f -- '--alias " + g_tag + "'; rm -rf " + dir).c_str());

    assert(!ours_up && "our listener must be killed");
    assert(foreign_up && "a foreign listener on the port must survive");
    assert(client_up && "a client connected to the port must survive");

    std::cout << "test_owned_python_reap: all assertions passed\n";
    return 0;
}
