// Shutdown must reap only the llama-servers THIS proxy spawned. A blanket
// `pkill -f llama-server` also killed llama-servers this stack never started —
// an embedding server, another launcher's inference servers, which may pass
// their own --slot-save-path. Ours are marked by --slot-save-path <MATRIX_SLOTS_DIR>.
//
// Live check with harmless stand-ins: `sh -c 'sleep …; :' <fake argv>` puts the
// fake llama-server command line in the process table without running anything.

#include "proxy_reap.h"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <unistd.h>

static std::string g_tag;

static void spawn(const std::string& fake_args) {
    std::string cmd = "sh -c 'sleep 60; :' llama-server " + fake_args + " --alias " + g_tag + " &";
    assert(std::system(cmd.c_str()) == 0);
}

static bool alive(const std::string& needle) {
    std::string cmd = "pgrep -f -- '" + needle + ".*--alias " + g_tag + "' >/dev/null";
    return std::system(cmd.c_str()) == 0;
}

int main() {
    g_tag = "reap-test-" + std::to_string(getpid());
    const std::string slots = "/tmp/matrix-slots." + g_tag;

    // Command shape: quoted, regex-escaped dir, anchored at a word boundary.
    const std::string cmd = proxy_reap::owned_llama_reap_cmd(slots);
    assert(cmd.find("pkill -f") == 0);
    assert(proxy_reap::owned_llama_reap_cmd(slots, 9).find("pkill -9 -f") == 0);
    assert(proxy_reap::owned_python_reap_cmd(slots, "", 9).find("pkill -9 -f") == 0);
    assert(cmd.find("matrix-slots\\." + g_tag) != std::string::npos);  // '.' escaped
    assert(proxy_reap::owned_llama_reap_cmd("/tmp/it's").find("it'\\''s") != std::string::npos);

    spawn("--port 0 --slot-save-path " + slots);                 // ours
    spawn("--port 0 --slot-save-path " + slots + "2");           // lookalike dir
    spawn("--embeddings --port 0");                              // an embedding server
    spawn("--port 0 --slot-save-path /Users/x/.local/state/slots");  // another launcher
    usleep(300 * 1000);
    assert(alive("--slot-save-path " + slots + " "));

    std::system(cmd.c_str());
    usleep(300 * 1000);

    const bool ours = alive("--slot-save-path " + slots + " ");
    const bool lookalike = alive("--slot-save-path " + slots + "2");
    const bool embed = alive("--embeddings");
    const bool other = alive("--slot-save-path /Users/x/");
    std::system(("pkill -f -- '--alias " + g_tag + "'").c_str());  // clean up stand-ins

    assert(!ours && "owned llama-server must be reaped");
    assert(lookalike && "a different slots dir sharing our prefix must survive");
    assert(embed && "an embedding server we did not start must survive");
    assert(other && "another launcher's llama-servers must survive");
    std::cout << "test_owned_reap: all assertions passed\n";
    return 0;
}
