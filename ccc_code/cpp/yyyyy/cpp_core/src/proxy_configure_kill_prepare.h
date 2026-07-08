#pragma once

#include <string>
#include <vector>

void proxy_configure_kill_old_and_prepare_dirs(const std::string& project_root);

// Incremental variant: create the runtime dirs and stop ONLY the servers on the
// given ports (by port, not by process name), waiting for each to free up. Ports
// not listed keep running. Empty `ports` just prepares dirs.
void proxy_configure_prepare_and_kill_ports(const std::vector<int>& ports,
                                            const std::string& project_root);
