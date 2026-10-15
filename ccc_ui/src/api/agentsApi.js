import { API_BASE, coalesce } from './base';

// Mode-related endpoints live in modesApi.js; re-exported here for backwards compat.
export { fetchModes, fetchActiveMode, setActiveMode, fetchModeAgents, setModeAgents } from './modesApi';

export async function fetchHistory() {
  const response = await fetch(`${API_BASE}/history`);
  if (!response.ok) throw new Error(`Failed to fetch history: ${response.status}`);
  return response.json();
}

export async function fetchAgents() {
  return coalesce('agents', async () => {
    const response = await fetch(`${API_BASE}/agents`);
    if (!response.ok) throw new Error(`Failed to fetch agents: ${response.status}`);
    return response.json();
  });
}
