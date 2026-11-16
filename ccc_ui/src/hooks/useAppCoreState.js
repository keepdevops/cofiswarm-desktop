import { useSwarm } from './useSwarm';
import { useCoordinatorState } from './useCoordinatorState';
import { useMemoryPressure } from './useMemoryPressure';
import { useAppState } from './useAppState';

export function useAppCoreState({ showToast }) {
  const swarm = useSwarm();
  const {
    responses, agentErrors, finalAnswer, loading, error, history, online, onlineKnown,
    submit, stop, loadHistory, checkStatus,
    setResponses, setFinalAnswer, lastMeta, setLastMeta,
    currentSession, setCurrentSession, backend, switchBackend,
  } = swarm;

  const coordinator = useCoordinatorState(online);
  const {
    activeAgents, modes, activeMode, kvReadings, kvFetchFailed, kvHistory, hostMemory,
    modeWarnings, refreshModes, refreshAgents, handleModeChange,
  } = coordinator;

  const memoryPressure = useMemoryPressure({ online, activeAgents, activeMode, kvReadings, hostMemory });

  const appState = useAppState({ error, showToast });

  return {
    responses, agentErrors, finalAnswer, loading, error, history, online, onlineKnown,
    submit, stop, loadHistory, checkStatus,
    setResponses, setFinalAnswer, lastMeta, setLastMeta,
    currentSession, setCurrentSession, backend, switchBackend,
    activeAgents, modes, activeMode, kvReadings, kvFetchFailed, kvHistory, hostMemory,
    modeWarnings, refreshModes, refreshAgents, handleModeChange,
    memoryPressure,
    ...appState,
  };
}
