import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import './workspace-messages.css';
import WorkspaceAgents from './WorkspaceAgents';
import WorkspaceAutotuneTable from './WorkspaceAutotuneTable';
import CoordinatorMemoryPanel from './CoordinatorMemoryPanel';
import KvSlotsPanel from './KvSlotsPanel';
import WorkspaceMessages from './WorkspaceMessages';
import MemoryControl from './MemoryControl';
import SessionSwitcher from './SessionSwitcher';
import DeployProgress from './DeployProgress';
import PendingEditsNotice from './PendingEditsNotice';
import WorkspaceModeBadge from './WorkspaceModeBadge';
import OrchestrationBar, { modeParamsOpts } from './OrchestrationBar';
import LivePathways from './LivePathways';
import { useModeGraph } from './useModeGraph';
import { usePreviewOr } from './useConfigurePreview';
import { withBackend } from './backendModelCheck';
import BackendMismatchNotice from './BackendMismatchNotice';
import { useReplyEdits } from './useReplyEdits';
import { useReplyOutcomes } from './useReplyOutcomes';
import { useReopenedRun } from './reopenedRun';
import ReopenedRunNotice from './ReopenedRunNotice';
import { useMemoryPrefs } from '../../hooks/useMemoryPrefs';
import { useStickToBottom } from './useStickToBottom';
import { useLiveRunCommit } from './useLiveRunCommit';
import { contextLabel, entryMessageId, entryVerdict, greeting, joinAgentReplies, messageId, useCreatedGraphReset, shortSessionId } from './workspaceSession';

/**
 * Workspace: a live coordinator session. Prompts go through onSubmit.
 * With no onSubmit, the composer shows an offline line.
 */
export default function Workspace({
  patternName, activeMode = null, modes = [], agents, edges = [], caption = '', online, activeAgents = [],
  kvReadings = [], kvHistory = new Map(),
  responses, finalAnswer, loading, stageOutputs, error, currentSession, lastMeta = null,
  history = [], onSubmit, onStop, runStoppedRef, onRefreshHistory, onRunOutcome, onConfigure, onClearSession, onSwitchSession, onModeChange,
  pendingEdits = 0, onDiscardEdits, onLaunch, launched = false, launching = false, deployStatus = 'idle', deployMsg = '', launchError = null,
  onShutdown, shuttingDown = false, shutdownError = null,
  autotunePlan = null, models = [], mapReady = false,
  onEditProposal, onDropProposal, onAppendProposal, onApplyAutotune,
  createdGraph = null, planState = null,
}) {
  // What is deployed, else the roster being edited. The greeting says how many
  // agents "are ready", so unlaunched Edit-dialog changes must not count.
  const roster = activeAgents.length > 0 ? activeAgents : agents;
  const readyCount = roster.length;
  const [tab, setTab] = useState('session');
  const [session, setSession] = useState(1);
  const [messages, setMessages] = useState(() => [greeting(1, patternName, readyCount)]);
  // Latest `messages` for stable callbacks (keeps CoordinatorBody's React.memo intact).
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const modeParamsRef = useRef({}); // roles from OrchestrationBar, sent with the next prompt
  const [roleParams, setRoleParams] = useState({}); // the same roles, drawn on the DAG
  const setModeParams = useCallback((p) => { modeParamsRef.current = p; setRoleParams(p || {}); }, []);
  const [draft, setDraft] = useState('');
  const [awaiting, setAwaiting] = useState(false);
  const { prefs: memoryPrefs, setPref: setMemoryPref, submitOpts: memoryOpts, unsaved } = useMemoryPrefs();
  const { show: notCarried, reopen, leave, noteSend } = useReopenedRun({
    history, currentSessionId: currentSession?.sessionId, running: awaiting || loading });
  const sentPromptRef = useRef('');    // the prompt the pending reply answers
  // Drop the previous run's responses until the next send. Parent state can lag.
  const [hiddenLive, setHiddenLive] = useState(false);

  // Aggregate the live streaming answer: the synthesized final if present,
  // otherwise the concatenated per-agent output as it arrives.
  const viewFinal = hiddenLive ? null : finalAnswer;
  const viewResponses = useMemo(() => (hiddenLive ? {} : responses), [hiddenLive, responses]);
  const viewStages = hiddenLive ? [] : stageOutputs;
  const liveText = useMemo(
    () => (viewFinal ? viewFinal : joinAgentReplies(viewResponses)),
    [viewFinal, viewResponses],
  );

  const { bodyRef, pin, onBodyScroll } = useStickToBottom(messages, liveText, awaiting);

  const { begin: beginRun, stop: stopRun, abandon: abandonRun } = useLiveRunCommit({
    hiddenLive, awaiting, loading, error, liveText, sentPromptRef, setMessages, setAwaiting, onStop, runStoppedRef,
    run: lastMeta?.runMark });

  const { editMessage, replyFor } = useReplyEdits({ messagesRef, setMessages, history });
  const noteOutcome = useReplyOutcomes({ setMessages, history, onRunOutcome });

  const { preview, problems: planProblems, budget, offline, unreachable, loading: planLoading, error: planError, unjudged } =
    usePreviewOr(planState, agents, online);
  const backendProblems = useMemo(() => withBackend(planProblems, agents), [planProblems, agents]);

  const send = useCallback(() => {
    const text = draft.trim();
    if (!text || awaiting) return;
    pin(); // re-pin: the user wants to watch their new reply
    setHiddenLive(false);
    sentPromptRef.current = text;
    noteSend(activeMode);
    const sentAt = beginRun();
    setMessages((m) => [...m, { id: messageId('u'), from: 'user', text, sentAt }]);
    setDraft('');
    if (typeof onSubmit === 'function') {
      setAwaiting(true);
      try {
        const opts = { ...modeParamsOpts(modeParamsRef.current), ...memoryOpts };
        if (budget) opts.budget = budget;
        onSubmit(text, 0.7, opts);
      } catch (err) {
        console.error('Workspace: onSubmit failed:', err);
        setAwaiting(false);
        setMessages((m) => [...m, {
          id: messageId('e'), from: 'coordinator',
          text: `⚠ Failed to reach the coordinator: ${err.message}`,
        }]);
      }
    } else {
      setMessages((m) => [...m, {
        id: messageId('c'), from: 'coordinator',
        text: `Routing your request through the ${patternName} pattern across ${agents.length} agents… (offline demo)`,
      }]);
    }
  }, [draft, awaiting, onSubmit, patternName, agents.length, beginRun, budget, memoryOpts, pin, noteSend, activeMode]);

  // Start a fresh session: stop a running prompt, clear the live coordinator session
  // (so a new session_id is minted on the next prompt) and reset the transcript.
  const newSession = useCallback(() => {
    abandonRun(); // first: stopping flushes what had arrived, and the clear drops it
    pin(); // fresh transcript starts pinned to the bottom
    try { onClearSession?.(); }
    catch (err) {
      console.error('Workspace: New Prompt failed to clear the coordinator session:', err);
    }
    leave();
    setHiddenLive(true);
    const next = session + 1;
    setSession(next);
    setMessages([greeting(next, patternName, readyCount)]);
    setDraft('');
    setAwaiting(false);
    setTab('session');
  }, [abandonRun, onClearSession, session, patternName, readyCount, pin, leave]);
  const resetRef = useRef(newSession);
  resetRef.current = newSession;
  useCreatedGraphReset(createdGraph, activeMode, resetRef);

  // Switch to a past session: rebuild the transcript from that session's runs
  // (prompt → user bubble, synthesized/agent output → coordinator bubble) and
  // re-point the live coordinator session so follow-up prompts continue it.
  const switchSession = useCallback((sessionId) => {
    const entries = (history || []).filter((e) => e._session_id === sessionId);
    if (entries.length === 0) return;
    abandonRun();
    pin(); // rebuilt transcript starts pinned to the bottom
    const rebuilt = [greeting('history', patternName, readyCount)];
    entries.forEach((e, i) => {
      if (e.prompt) rebuilt.push({ id: entryMessageId('hu', e, i), from: 'user', text: e.prompt });
      const reply = replyFor(e);
      // Carry the server key so in-editor edits and votes can be saved.
      if (reply) rebuilt.push({ id: entryMessageId('hc', e, i), from: 'coordinator', text: reply, runId: e._run_id, outcome: entryVerdict(e) });
    });
    setHiddenLive(false);
    setMessages(rebuilt);
    setDraft('');
    setAwaiting(false);
    setTab('session');
    reopen(sessionId);
    onSwitchSession?.(sessionId);
  }, [history, patternName, readyCount, onSwitchSession, replyFor, abandonRun, pin, reopen]);

  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  const liveLabel = online ? '↻ LIVE' : '○ OFFLINE';
  const deploying = launching || deployStatus === 'deploying';
  const graph = useModeGraph({ activeMode, modes, online, launched, roleParams,
    canvasAgents: agents, canvasEdges: edges, canvasCaption: caption, liveAgents: activeAgents });

  return (
    <div className="cf-screen cf-workspace">
      <div className="cf-workspace__top">
        <h1 className="cf-workspace__title">
          Workspace Prompt <span className={`cf-live${online ? '' : ' cf-live--off'}`}>{liveLabel}</span>
        </h1>
        <button type="button" className="cf-btn cf-btn--ghost cf-workspace__back" onClick={onConfigure}>
          <span aria-hidden="true">←</span> Configure Agents
        </button>
      </div>
      <p className="cf-workspace__sub">
        {patternName}{activeMode ? ` · ${activeMode}` : ''}
        <WorkspaceModeBadge modes={modes} activeMode={activeMode} />
      </p>
      <OrchestrationBar modes={modes} activeMode={activeMode} activeAgents={activeAgents}
        onModeChange={onModeChange} onParamsChange={setModeParams} />
      <div className="cf-configure__actions cf-workspace__actions">
        <SessionSwitcher
          history={history}
          currentSessionId={currentSession?.sessionId}
          onPick={switchSession} onOpen={onRefreshHistory}
        />
        <button type="button" className="cf-btn cf-btn--light" onClick={onLaunch}
          title={unreachable ? 'The proxy is offline — start it to launch'
            : (backendProblems[0] ? `${backendProblems[0].agent}: ${backendProblems[0].message}` : undefined)}
          disabled={!onLaunch || deploying || unreachable || backendProblems.length > 0
            || (launched && !pendingEdits) || agents.length === 0}>
          {deploying ? 'Launching…' : <>🚀 Launch Agent Swarm</>}
        </button>
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--danger" onClick={onShutdown}
          disabled={!onShutdown}>
          {shuttingDown ? 'Shutting down…' : <>⏹ Shutdown Agent Swarm</>}
        </button>
        <button type="button" className="cf-btn cf-btn--ghost" onClick={newSession}>
          + New Prompt
        </button>
      </div>

      <PendingEditsNotice count={pendingEdits} onDiscard={onDiscardEdits} />
      <BackendMismatchNotice problems={backendProblems} models={models} error={unjudged} />
      {deployStatus === 'error' || (launchError && !deploying)
        ? <p className="cf-deploy-status cf-deploy-status--error">Launch error: {deployMsg || launchError}</p>
        : deploying && <DeployProgress label="Starting servers…" />}
      {shutdownError && (
        <p className="cf-deploy-status cf-deploy-status--error">Shutdown error: {shutdownError}</p>
      )}

      <div className="cf-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'session'}
          className={`cf-tab${tab === 'session' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('session')}>💬 Session</button>
        <button type="button" role="tab" aria-selected={tab === 'messages'}
          className={`cf-tab${tab === 'messages' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('messages')}>Messages</button>
        <button type="button" role="tab" aria-selected={tab === 'agents'}
          className={`cf-tab${tab === 'agents' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('agents')}>📊 Live Statistics <span className="cf-count">{roster.length}</span></button>
      </div>

      <div className="cf-pathways" hidden={tab !== 'messages'}>
        {graph.agents.length > 0 ? (
          <LivePathways
            fill
            agents={graph.agents} edges={graph.edges} loading={hiddenLive ? false : loading}
            responses={viewResponses} stageOutputs={viewStages} caption={graph.caption}
            graphStop={hiddenLive ? null : lastMeta?.graphStop}
            route={hiddenLive ? null : lastMeta?.route}
          />
        ) : (
          <p className="cf-graph__legend">No message pathways yet.</p>
        )}
      </div>

      {tab === 'session' ? (
        <div className="cf-session">
          <div className="cf-session__head">
            <div>
              <h2 className="cf-session__title">
                Prompt Session{session > 1 ? ` #${session}` : ''}
              </h2>
              <p className="cf-session__sub">
                Multi-agent orchestration active
                {currentSession?.sessionId ? ` · ${shortSessionId(currentSession.sessionId)}` : ''}
              </p>
            </div>
            {contextLabel(agents) && <span className="cf-context" title="Context window per agent">🧠 Context: {contextLabel(agents)}</span>}
          </div>
          <WorkspaceMessages messages={messages} awaiting={awaiting} liveText={liveText}
            onEdit={editMessage} onOutcome={noteOutcome} lessons={memoryPrefs.lessons}
            bodyRef={bodyRef} onScroll={onBodyScroll} />
          <div className="cf-composer">
            <input className="cf-input cf-composer__input" placeholder="Ask the coordinator team anything…"
              value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} />
            {awaiting && onStop ? (
              <button type="button" className="cf-send cf-send--stop" aria-label="Stop"
                title="Stop this run and keep what has arrived" onClick={stopRun}>■</button>
            ) : (
              <button type="button" className="cf-send" aria-label="Send" disabled={!draft.trim() || awaiting}
                onClick={send}>➤</button>
            )}
          </div>
          <ReopenedRunNotice show={notCarried} recall={memoryPrefs.recall} />
          <MemoryControl prefs={memoryPrefs} setPref={setMemoryPref} unsaved={unsaved}
            rag={hiddenLive ? null : lastMeta?.rag} />
        </div>
      ) : tab === 'agents' ? (
        <div className="cf-stats">
          <WorkspaceAutotuneTable
            agents={agents} plan={autotunePlan} models={models} mapReady={mapReady}
            onChange={onEditProposal} onDelete={onDropProposal}
            onAppend={onAppendProposal} onApply={onApplyAutotune}
          />
          <CoordinatorMemoryPanel budget={budget} offline={offline} loading={planLoading} error={planError}
            servers={preview?.servers}
            kvReadings={kvReadings} />
          <KvSlotsPanel active={kvReadings.length > 0} />
          <WorkspaceAgents roster={roster} kvReadings={kvReadings} kvHistory={kvHistory} />
        </div>
      ) : null}
    </div>
  );
}
