import { API_BASE, coalesce } from './base';

export async function fetchModes() {
  return coalesce('modes', async () => {
    const response = await fetch(`${API_BASE}/modes`);
    if (!response.ok) throw new Error(`Failed to fetch modes: ${response.status}`);
    const data = await response.json();
    return Array.isArray(data) ? data : [];
  });
}

export async function setActiveMode(name) {
  const response = await fetch(`${API_BASE}/modes/active`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: name }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to set mode: ${response.status}`);
  }
  return response.json();
}

export async function fetchModeAgents(name) {
  const response = await fetch(`${API_BASE}/modes/${encodeURIComponent(name)}/agents`);
  if (!response.ok) throw new Error(`Failed to fetch mode agents: ${response.status}`);
  const data = await response.json();
  if (!data || typeof data !== 'object') return { agents: [], available: [], stale: [] };
  return {
    ...data,
    agents:    Array.isArray(data.agents)    ? data.agents    : [],
    available: Array.isArray(data.available) ? data.available : [],
    stale:     Array.isArray(data.stale)     ? data.stale     : [],
    edges:     Array.isArray(data.edges)     ? data.edges     : [],
  };
}
