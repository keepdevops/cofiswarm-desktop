import { coalesce } from './base';
import { send } from './httpClient';

// Mode-related endpoints live in modesApi.js; re-exported here for backwards compat.
export { fetchModes, setActiveMode, fetchModeAgents } from './modesApi';

export async function fetchHistory() {
  const response = await send(`/history`);
  if (!response.ok) throw new Error(`Failed to fetch history: ${response.status}`);
  return response.json();
}

export async function fetchAgents() {
  return coalesce('agents', async () => {
    const response = await send(`/agents`);
    if (!response.ok) throw new Error(`Failed to fetch agents: ${response.status}`);
    return response.json();
  });
}
