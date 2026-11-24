import { useState, useCallback, useRef } from 'react';
import { saveRoster, shutdownSwarm } from '../../api/client';
import { persistLaunchGraph } from './coordinatorLaunchPersist';

/**
 * Launch + Shutdown for the Coordinator's Workspace buttons, and the state both
 * surface. Lives at layout level (not in Workspace) so the `launched` latch
 * survives leaving to Configure and back.
 */
export function useSwarmLaunch({
  launch, reset, pattern, agents, edges, rounds, graphHasCycle,
  graphPresets, payloadFor, onModeChange, stopRun, stopThenClear, onSaved,
}) {
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState(null);
  // Sticky across wizard steps: once a launch succeeds the Launch button stays
  // grayed (can't re-fire the swarm). Reset on a fresh launch/error.
  const [launched, setLaunched] = useState(false);
  // Hard-stop the swarm from the Workspace "Shutdown Agent Swarm" button. In
  // flight while the proxy reaps servers; ref guard coalesces a double-click into
  // a single POST without disabling the (always-clickable) button.
  const [shuttingDown, setShuttingDown] = useState(false);
  const [shutdownError, setShutdownError] = useState(null);
  const shuttingDownRef = useRef(false);

  const handleLaunch = useCallback(async () => {
    setLaunching(true);
    setLaunchError(null);
    setLaunched(false);
    try {
      const result = await launch(pattern, agents);
      // Only advance to the Workspace on success. On failure, stay on Configure
      // with the error visible so the user can fix it and retry — the button
      // re-enables (setLaunching(false) below). This replaces the old finally
      // that advanced + reset() unconditionally, discarding the error state.
      if (result?.error) {
        setLaunchError(result.error.message || 'Launch failed. Check the CONFIGURE logs.');
        return;
      }
      // Save what was deployed, so the edits outlive this stack. Runs before the
      // graph save because both rewrite the config file. On failure the edits
      // stay pending, which also leaves Launch enabled to retry.
      let saveError = null;
      if (result?.deployed) {
        try {
          await saveRoster(result.sentAgents);
          onSaved?.(agents);
        } catch (err) {
          console.error('CoordinatorLayout: saving the launched roster failed:', err);
          saveError = `Swarm launched, but its agent edits could not be saved: ${err.message}`;
        }
      }
      // Built-in modes never receive edges: a canvas with edges launches as a
      // graph mode (named, or the scratch graph-<pattern>). Failures here are
      // shown but do not fail an otherwise-successful deploy.
      const persistError = await persistLaunchGraph({
        deployed: !!result?.deployed, pattern, agents, edges, rounds, graphHasCycle,
        graphPresets, payloadFor, onModeChange,
      });
      const notice = saveError || persistError || result?.modeError;
      if (notice) setLaunchError(notice);
      reset();
      // Latch the button ONLY when a deploy actually reached the proxy.
      // launch() also returns success-with-no-deploy — no roles in swarm-config,
      // or a risk-gate confirm the user cancelled — as { deployed:false,
      // error:null }. Graying the button on those is a silent failure: nothing
      // was started, yet the only control that could start it is dead for the
      // rest of the session.
      if (!result?.deployed) {
        console.error('CoordinatorLayout: launch completed without deploying — ' +
          'no roles in swarm-config, or the risk gate was declined.');
        setLaunchError('Nothing was launched. No roster is loaded, or the memory warning was declined.');
        return;
      }
      setLaunched(true);       // launch succeeded → keep the Launch button grayed
      stopThenClear();         // start every launch on a fresh coordinator session
      // No navigation here: launching runs from the Workspace page's "Launch
      // Agent Swarm" button, so we stay put. The ↻ LIVE badge + deploy status on
      // that page surface the result. Reaching the Workspace is a separate manual
      // step ("Workspace Prompt →" on Configure).
    } catch (err) {
      console.error('CoordinatorLayout: launch failed:', err);
      setLaunchError(err.message || 'Launch failed unexpectedly.');
    } finally {
      setLaunching(false);
    }
  }, [launch, pattern, agents, edges, rounds, graphHasCycle, reset, graphPresets,
      onModeChange, stopThenClear, payloadFor, onSaved]);

  // Hard-stop the running swarm. Reaps every inference server + the coordinator
  // via the proxy, then re-enables Launch (setLaunched(false)) and drops the live
  // session — the coordinator is gone. Stays on the Workspace page (no nav). The
  // ↻ LIVE badge flips to ○ OFFLINE on the next online poll. No confirm by design
  // (the button is meant to be clickable at any time).
  const handleShutdown = useCallback(async () => {
    if (shuttingDownRef.current) return;   // coalesce a double-click
    shuttingDownRef.current = true;
    setShuttingDown(true);
    setShutdownError(null);
    stopRun();   // first: a run the reap cut off would end as an engine error
    try {
      await shutdownSwarm();
    } catch (err) {
      console.error('CoordinatorLayout: shutdown failed:', err);
      setShutdownError(err.message || 'Shutdown failed unexpectedly.');
    } finally {
      // Re-enable Launch UNCONDITIONALLY — outside the try, so a failed (or
      // only partly-successful) reap can't strand the user. `launched` is a
      // UI latch meaning "a launch is standing", not a claim about the
      // backend: once Shutdown is pressed that latch must drop, or the Launch
      // button stays grayed for the rest of the session with no way back
      // short of a page reload. A real reap failure still shows inline via
      // shutdownError, and re-launching a swarm that never died is safe
      // (/api/configure respawns idempotently).
      setLaunched(false);
      stopThenClear();         // coordinator is gone → drop the live session, and a run sent meanwhile
      shuttingDownRef.current = false;
      setShuttingDown(false);
    }
  }, [stopRun, stopThenClear]);

  return {
    launching, launchError, launched, shuttingDown, shutdownError,
    handleLaunch, handleShutdown,
  };
}
