import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import WorkspaceAgents from './WorkspaceAgents';
import WorkspaceAutotuneTable from './WorkspaceAutotuneTable';
import CoordinatorMemoryPanel from './CoordinatorMemoryPanel';
import KvSlotsPanel from './KvSlotsPanel';
import CoordinatorBody from './CoordinatorBody';
import UserPromptBody from './UserPromptBody';
import SessionSwitcher from './SessionSwitcher';
import DeployProgress from './DeployProgress';
import PendingEditsNotice from './PendingEditsNotice';
import WorkspaceModeBadge from './WorkspaceModeBadge';
import OrchestrationBar, { modeParamsOpts } from './OrchestrationBar';
import LivePathways from './LivePathways';
import { useModeGraph } from './useModeGraph';
import { useConfigurePreview } from './useConfigurePreview';
import { useReplyEdits } from './useReplyEdits';
import { useLiveRunCommit } from './useLiveRunCommit';
import { contextLabel, greeting, joinAgentReplies, useCreatedGraphReset, shortSessionId } from './workspaceSession';

/**
 * Step 3 — "Workspace". A live coordinator session. Prompts are sent through
 * the app-wide onSubmit (→ POST /architect/stream); per-agent tokens, the
 * synthesized final answer, loading and errors stream back via props. Falls
 * back to a self-contained scripted reply when no onSubmit is wired (offline
 * demo), so the composer always yields visible feedback.
 */
export default function Workspace({
  patternName, activeMode = null, modes = [], agents, edges = [], caption = '', online, activeAgents = [],
  kvReadings = [], kvHistory = new Map(),
  responses, finalAnswer, loading, stageOutputs, error, currentSession,
  history = [], onSubmit, onStop, onRefreshHistory, onConfigure, onClearSession, onSwitchSession, onModeChange,
  pendingEdits = 0, onDiscardEdits, onLaunch, launched = false, launching = false, deployStatus = 'idle', deployMsg = '', launchError = null,
  onShutdown, shuttingDown = false, shutdownError = null,
  autotunePlan = null, models = [], mapReady = false,
  onEditProposal, onDropProposal, onAppendProposal, onApplyAutotune,
  createdGraph = null,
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
  const sentPromptRef = useRef('');    // the prompt the pending reply answers
  // Drop the previous run's responses until the next send. Parent state can lag.
  const [hiddenLive, setHiddenLive] = useState(false);
  const bodyRef = useRef(null);
  // Stick-to-bottom intent: false once the user scrolls up, so live liveText
  // churn doesn't yank them back down. A ref so scroll ticks don't re-render.
  const stickRef = useRef(true);

  // Aggregate the live streaming answer: the synthesized final if present,
  // otherwise the concatenated per-agent output as it arrives.
  const viewFinal = hiddenLive ? null : finalAnswer;
  const viewResponses = useMemo(() => (hiddenLive ? {} : responses), [hiddenLive, responses]);
  const viewStages = hiddenLive ? [] : stageOutputs;
  const liveText = useMemo(
    () => (viewFinal ? viewFinal : joinAgentReplies(viewResponses)),
    [viewFinal, viewResponses],
  );

  const onBodyScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (stickRef.current && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [messages, liveText, awaiting]);

  const { begin: beginRun, stop: stopRun, abandon: abandonRun } = useLiveRunCommit({
    hiddenLive, awaiting, loading, error, liveText, sentPromptRef, setMessages, setAwaiting, onStop });

  const { editMessage, replyFor } = useReplyEdits({ messagesRef, setMessages, history });

  const send = useCallback(() => {
    const text = draft.trim();
    if (!text || awaiting) return;
    stickRef.current = true; // re-pin: the user wants to watch their new reply
    setHiddenLive(false);
    sentPromptRef.current = text;
    beginRun();
    setMessages((m) => [...m, { id: `u${m.length}`, from: 'user', text }]);
    setDraft('');
    if (typeof onSubmit === 'function') {
      setAwaiting(true);
      try {
        onSubmit(text, 0.7, modeParamsOpts(modeParamsRef.current));
      } catch (err) {
        console.error('Workspace: onSubmit failed:', err);
        setAwaiting(false);
        setMessages((m) => [...m, {
          id: `e${m.length}`, from: 'coordinator',
          text: `⚠ Failed to reach the coordinator: ${err.message}`,
        }]);
      }
    } else {
      setMessages((m) => [...m, {
        id: `c${m.length}`, from: 'coordinator',
        text: `Routing your request through the ${patternName} pattern across ${agents.length} agents… (offline demo)`,
      }]);
    }
  }, [draft, awaiting, onSubmit, patternName, agents.length, beginRun]);

  // Start a fresh session: clear the live coordinator session (so a new
  // session_id is minted on the next prompt) and reset the transcript.
  const newSession = useCallback(() => {
    stickRef.current = true; // fresh transcript starts pinned to the bottom
    try { onClearSession?.(); }
    catch (err) {
      console.error('Workspace: New Prompt failed to clear the coordinator session:', err);
    }
    setHiddenLive(true);
    const next = session + 1;
    setSession(next);
    setMessages([greeting(next, patternName, readyCount)]);
    setDraft('');
    setAwaiting(false);
    setTab('session');
  }, [onClearSession, session, patternName, readyCount]);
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
    stickRef.current = true; // rebuilt transcript starts pinned to the bottom
    const rebuilt = [greeting('history', patternName, readyCount)];
    entries.forEach((e, i) => {
      if (e.prompt) rebuilt.push({ id: `hu${i}`, from: 'user', text: e.prompt });
      const reply = replyFor(e);
      // Carry the server key so in-editor edits can be saved (useReplyEdits).
      if (reply) rebuilt.push({ id: `hc${i}`, from: 'coordinator', text: reply, runId: e._run_id });
    });
    setHiddenLive(false);
    setMessages(rebuilt);
    setDraft('');
    setAwaiting(false);
    setTab('session');
    onSwitchSession?.(sessionId);
  }, [history, patternName, readyCount, onSwitchSession, replyFor, abandonRun]);

  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  const liveLabel = online ? '↻ LIVE' : '○ OFFLINE';
  const deploying = launching || deployStatus === 'deploying';
  // One plan per roster change; with the proxy unreachable Launch has nothing to ask.
  const { preview, budget, offline, unreachable, loading: planLoading, error: planError } = useConfigurePreview(agents, online);
  // The DAG follows the Orchestration dropdown, not just what Launch deployed.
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
          title={unreachable ? 'The proxy is offline — start it to launch' : undefined}
          disabled={!onLaunch || deploying || unreachable || (launched && !pendingEdits) || agents.length === 0}>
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
      {(deploying || deployStatus === 'error') && (
        deployStatus === 'error'
          ? <p className="cf-deploy-status cf-deploy-status--error">Launch error: {deployMsg}</p>
          : <DeployProgress label="Starting servers…" />
      )}
      {launchError && deployStatus !== 'error' && !deploying && (
        <p className="cf-deploy-status cf-deploy-status--error">Launch error: {launchError}</p>
      )}
      {shutdownError && (
        <p className="cf-deploy-status cf-deploy-status--error">Shutdown error: {shutdownError}</p>
      )}

      <div className="cf-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'session'}
          className={`cf-tab${tab === 'session' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('session')}>💬 Session</button>
        <button type="button" role="tab" aria-selected={tab === 'agents'}
          className={`cf-tab${tab === 'agents' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('agents')}>📊 Live Statistics <span className="cf-count">{roster.length}</span></button>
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
          <LivePathways
            agents={graph.agents} edges={graph.edges} loading={hiddenLive ? false : loading}
            responses={viewResponses} stageOutputs={viewStages} caption={graph.caption}
          />
          <div className="cf-session__body" ref={bodyRef} onScroll={onBodyScroll}>
            {messages.map((m) => (
              <div key={m.id} className={`cf-msg cf-msg--${m.from}`}>
                {m.from === 'coordinator' && <span className="cf-msg__avatar">☕</span>}
                <div className="cf-msg__col">
                  {m.from === 'coordinator' && <span className="cf-msg__who">Coordinator Team</span>}
                  <div className="cf-msg__bubble">
                    {m.from === 'coordinator' ? <CoordinatorBody text={m.text} messageId={m.id} onEdit={editMessage} />
                      : <UserPromptBody text={m.text} />}
                  </div>
                </div>
              </div>
            ))}
            {awaiting && (
              <div className="cf-msg cf-msg--coordinator">
                <span className="cf-msg__avatar">☕</span>
                <div className="cf-msg__col">
                  <span className="cf-msg__who">Coordinator Team</span>
                  <div className="cf-msg__bubble">
                    {liveText
                      ? <CoordinatorBody text={liveText} />
                      : <span className="cf-typing">● ● ●</span>}
                  </div>
                </div>
              </div>
            )}
          </div>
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
        </div>
      ) : (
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
      )}
    </div>
  );
}
