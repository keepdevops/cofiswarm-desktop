import { useSwarm } from './useSwarm';
import { useCoordinatorState } from './useCoordinatorState';
import { useMemoryPressure } from './useMemoryPressure';
import { useAppState } from './useAppState';

export function useAppCoreState({ showToast }) {
  const swarm = useSwarm();
  const {
    responses, finalAnswer, loading, error, history, online,
    submit, loadHistory, checkStatus,
    setResponses, setFinalAnswer, lastMeta, setLastMeta,
    currentSession, setCurrentSession, backend,
  } = swarm;

  const coordinator = useCoordinatorState(online);
  const {
    activeAgents, modes, activeMode, kvReadings, kvHistory, hostMemory,
    modeWarnings, refreshModes, refreshAgents, handleModeChange,
  } = coordinator;

  const memoryPressure = useMemoryPressure({ online, activeAgents, activeMode, kvReadings, hostMemory });

  const appState = useAppState({ error, showToast });

  return {
    responses, finalAnswer, loading, error, history, online,
    submit, loadHistory, checkStatus,
    setResponses, setFinalAnswer, lastMeta, setLastMeta,
    currentSession, setCurrentSession, backend,
    activeAgents, modes, activeMode, kvReadings, kvHistory, hostMemory,
    modeWarnings, refreshModes, refreshAgents, handleModeChange,
    memoryPressure,
    ...appState,
  };
}
