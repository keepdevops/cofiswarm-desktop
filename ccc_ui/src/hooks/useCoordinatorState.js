import { useEffect, useRef, useState } from 'react';
import {
  fetchModels,
  fetchSwarmConfig,
  fetchHostMemory,
} from '../api/swarmApi';
import { useKvPoller } from './useKvPoller';
import { useKvHistory } from './useKvHistory';
import { useCoordinatorRefresh } from './useCoordinatorRefresh';
import { lastKnownHostMemory, rememberHostMemory } from '../utils/hostMemoryCache';

const MEMORY_POLL_MS = 2000;

export function useCoordinatorState(online) {
  const [activeAgents, setActiveAgents] = useState([]);
  const [agentMeta, setAgentMeta]       = useState({});
  const [modes, setModes]               = useState([]);
  const [activeMode, setActiveModeState] = useState(null);
  const { kvReadings, kvFetchFailed }   = useKvPoller(online);
  const kvHistory                       = useKvHistory(kvReadings);
  // Seeded from the last reading on this machine, so the first render (and any
  // time the proxy is down) budgets against its real size, not the 12 GB tier.
  const [hostMemory, setHostMemory]     = useState(() => lastKnownHostMemory());
  const [modeWarnings, setModeWarnings] = useState([]);

  const activeModeRef   = useRef(null);
  const activeAgentsRef = useRef([]);
  const mountedRef      = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const { refreshModes, refreshAgents, handleModeChange } = useCoordinatorRefresh({
    mountedRef, activeModeRef, activeAgentsRef, agentMeta,
    setActiveAgents, setModes, setActiveModeState, setModeWarnings,
  });

  // Host unified-memory polling (proxy /api/memory — works before coordinator routes).
  // Deliberately NOT gated on `online` (coordinator health): the pre-launch risk
  // gate needs the real host total, and the coordinator only exists after launch.
  // Gating it made every first launch band against the 12 GB fallback.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const data = await fetchHostMemory();
        if (cancelled) return;
        if (data?.ok) {
          rememberHostMemory(data);
          setHostMemory(data);
        } else {
          setHostMemory(lastKnownHostMemory() ?? data);
        }
      } catch (err) {
        console.error('Host memory poll failed:', err);
        if (!cancelled) setHostMemory(lastKnownHostMemory() ?? { ok: false, source: 'host' });
      }
    };
    tick();
    const id = setInterval(tick, MEMORY_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Refresh agent metadata from swarm config whenever coordinator comes online.
  useEffect(() => {
    if (!online) return;
    // Each failure is logged; the other half still fills what it can.
    Promise.all([
      fetchSwarmConfig().catch((err) => { console.error('useCoordinatorState: loading the swarm config failed:', err); return null; }),
      fetchModels().catch((err) => { console.error('useCoordinatorState: loading the model list failed:', err); return []; }),
    ])
      .then(([cfg, models]) => {
        if (!mountedRef.current || !cfg?.agents) return;
        const pathToBackend = Object.fromEntries((models || []).map(m => [m.path, m.backend]));
        const meta = {};
        cfg.agents.forEach(a => {
          meta[a.name] = {
            model:   a.model   || null,
            backend: a.backend || a.engine || pathToBackend[a.model] || null,
          };
        });
        setAgentMeta(meta);
      })
      .catch(err => console.error('Failed to load agent metadata:', err));
  }, [online]);

  // Refresh agents + modes when coordinator comes online.
  useEffect(() => {
    if (online) { refreshModes(); refreshAgents(); }
  }, [online, refreshModes, refreshAgents]);

  return {
    activeAgents, agentMeta, modes, activeMode,
    kvReadings, kvFetchFailed, kvHistory,
    hostMemory,
    modeWarnings, refreshModes, refreshAgents, handleModeChange,
  };
}
