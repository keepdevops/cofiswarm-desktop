#pragma once

#include <string>
#include <vector>

// Create the runtime dirs and stop ONLY the servers on the given ports (by port,
// not by process name), waiting for each to free up. Ports not listed keep
// running. Empty `ports` just prepares dirs. (The old blanket variant, which
// pkilled every llama-server and swept 8080-8090, was unused and removed — it
// took down the Go lineage's embed server on :8090.)
void proxy_configure_prepare_and_kill_ports(const std::vector<int>& ports,
                                            const std::string& project_root);
