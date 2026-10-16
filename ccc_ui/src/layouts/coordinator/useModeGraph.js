import { useEffect, useMemo, useState } from 'react';
import { fetchModeAgents } from '../../api/modesApi';
import { modeGraphView } from './workspaceModeGraph';

/**
 * The Workspace DAG follows the active mode. A C++ mode's topology is fetched
 * from the coordinator whenever the mode changes (or a relaunch re-saves it);
 * until it arrives, or if it fails, the Configure canvas is shown. Python
 * modes are drawn from the role picks and need no fetch.
 */
export function useModeGraph({
  activeMode, modes, online, launched, roleParams, canvasAgents, canvasEdges, canvasCaption, liveAgents,
}) {
  const [cfg, setCfg] = useState(null);
  const info = (modes || []).find((m) => m.name === activeMode);
  const cpp = !!info && info.backend !== 'python';

  useEffect(() => {
    setCfg(null);
    if (!cpp || !online) return undefined;
    let live = true;
    fetchModeAgents(activeMode)
      .then((data) => { if (live) setCfg({ mode: activeMode, ...data }); })
      .catch((err) => {
        console.error(`useModeGraph: loading the "${activeMode}" topology failed; showing the canvas:`, err);
      });
    return () => { live = false; };
  }, [activeMode, cpp, online, launched]);

  return useMemo(() => {
    const view = modeGraphView({
      mode: activeMode, modes, roleParams, canvasAgents, liveAgents,
      cfg: cfg && cfg.mode === activeMode ? cfg : null,
    });
    if (view && view.agents.length) return view;
    return { agents: canvasAgents, edges: canvasEdges, caption: canvasCaption };
  }, [activeMode, modes, roleParams, canvasAgents, liveAgents, cfg, canvasEdges, canvasCaption]);
}
