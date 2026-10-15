// KV clear/evict must erase every slot the SERVER has, not one per agent.
//
// coordinator_kv_ops counted agents per port and erased that many slots. An
// agent's `parallel` override gives one agent several slots (scout: 1 agent,
// 3 slots), so slots 1..2 were never cleared. The count now comes from the
// server's /props total_slots; agents per port is only the fallback.
//
// A python stub plays llama-server: /props reports total_slots=3 and every
// erase is appended to a log file the test reads back.

#include "coordinator_kv_ops.h"

#include <cassert>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <set>
#include <string>
#include <unistd.h>

static const char* STUB =
    "import http.server,sys,json\n"
    "log=open(sys.argv[2],'a')\n"
    "class H(http.server.BaseHTTPRequestHandler):\n"
    "  def log_message(self,*a): pass\n"
    "  def _ok(self,b):\n"
    "    self.send_response(200); self.send_header('Content-Type','application/json')\n"
    "    self.end_headers(); self.wfile.write(json.dumps(b).encode())\n"
    "  def do_GET(self):\n"
    "    if self.path=='/props': self._ok({'total_slots':int(sys.argv[3])})\n"
    "    else: self.send_response(404); self.end_headers()\n"
    "  def do_POST(self):\n"
    "    log.write(self.path+'\\n'); log.flush(); self._ok({'n_erased':0})\n"
    "s=http.server.HTTPServer(('127.0.0.1',0),H)\n"
    "open(sys.argv[1],'w').write(str(s.server_address[1]))\n"
    "s.serve_forever()\n";

static int start_stub(const std::string& dir, int total_slots) {
    std::ofstream(dir + "/stub.py") << STUB;
    std::string cmd = "python3 " + dir + "/stub.py " + dir + "/port " + dir + "/log " +
                      std::to_string(total_slots) + " >/dev/null 2>&1 & echo $! > " + dir + "/pid";
    assert(std::system(cmd.c_str()) == 0);
    for (int i = 0; i < 50; ++i) {
        std::ifstream f(dir + "/port");
        int port = 0;
        if (f >> port && port > 0) return port;
        usleep(100 * 1000);
    }
    assert(false && "stub never started");
    return 0;
}

static std::set<std::string> erased(const std::string& dir) {
    std::set<std::string> out;
    std::ifstream f(dir + "/log");
    for (std::string line; std::getline(f, line);) out.insert(line);
    return out;
}

int main() {
    const std::string dir = "/tmp/kv-erase-test-" + std::to_string(getpid());
    std::system(("rm -rf " + dir + " && mkdir -p " + dir).c_str());
    const int port = start_stub(dir, 3);

    // One agent on the port, three slots on the server.
    auto res = coordinator_kv_ops::clear_kv_on_ports({{port, 1}}, {{port, "llama"}});
    auto log = erased(dir);
    assert(res[port] == "cleared");
    assert(log.count("/slots/0?action=erase") && log.count("/slots/1?action=erase")
           && log.count("/slots/2?action=erase") && "every server slot must be erased");
    assert(log.size() == 3);

    // Evict path uses the same count.
    std::system((": > " + dir + "/log").c_str());  // truncate: the stub keeps it open
    auto ev = coordinator_kv_ops::evict_slots_on_ports({{port, 1}});
    assert(ev[std::to_string(port)]["slots_attempted"] == 3);
    assert(erased(dir).size() == 3);

    // MLX ports have no slot API: reported as skipped, nothing sent.
    std::system((": > " + dir + "/log").c_str());  // truncate: the stub keeps it open
    auto mlx = coordinator_kv_ops::clear_kv_on_ports({{port, 1}}, {{port, "mlx"}});
    assert(mlx[port].rfind("skipped", 0) == 0);
    assert(erased(dir).empty());

    std::system(("kill $(cat " + dir + "/pid); rm -rf " + dir).c_str());
    std::cout << "✅ test_kv_erase_all_slots: all assertions passed\n";
    return 0;
}
