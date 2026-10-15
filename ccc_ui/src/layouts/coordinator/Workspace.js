import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import WorkspaceAgents from './WorkspaceAgents';
import CoordinatorMemoryPanel from './CoordinatorMemoryPanel';
import CoordinatorBody from './CoordinatorBody';
import SessionSwitcher from './SessionSwitcher';
import DeployProgress from './DeployProgress';
import WorkspaceModeBadge from './WorkspaceModeBadge';
import OrchestrationBar, { modeParamsOpts } from './OrchestrationBar';
import LivePathways from './LivePathways';
import { updateOrchestrateHistory } from '../../api/orchestrateApi';

const greeting = (session, patternName, count) => ({
  id: `greet-${session}`, from: 'coordinator',
  text: `Hello! I'm running the ${patternName} architecture. ${count} specialized agents are ready.`,
});

// Keys on a history entry that are metadata, not per-agent output. Mirrors the
// set in useSessionHandlers so we reconstruct replies the same way.
const META_KEYS = new Set(['prompt', 'temperature', 'timestamp', '_final', '_mode', '_session_id', '_run_id']);

// Collapse one history run into the coordinator's reply text: the synthesized
// final if present, else the per-agent output joined the way liveText does.
const entryToReply = (entry) => {
  if (entry._final) return entry._final;
  const names = Object.keys(entry).filter((k) => !META_KEYS.has(k) && entry[k]);
  if (names.length === 0) return '';
  if (names.length === 1) return entry[names[0]];
  return names.map((n) => `**${n}**\n${entry[n]}`).join('\n\n');
};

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
  responses, finalAnswer, loading, stageOutputs, error, currentSession, risk = null,
  history = [], onSubmit, onConfigure, onClearSession, onSwitchSession, onModeChange,
  onLaunch, launched = false, launching = false, deployStatus = 'idle', deployMsg = '', launchError = null,
  onShutdown, shuttingDown = false, shutdownError = null,
}) {
  const [tab, setTab] = useState('session');
  const [session, setSession] = useState(1);
  const [messages, setMessages] = useState(() => [greeting(1, patternName, agents.length)]);
  // Mirror of `messages` for stable callbacks (editMessage) that need the latest
  // list without taking `messages` as a dep — which would defeat CoordinatorBody's
  // React.memo by re-creating its onEdit handler every render.
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const modeParamsRef = useRef({}); // roles from OrchestrationBar, sent with the next prompt
  const setModeParams = useCallback((p) => { modeParamsRef.current = p; }, []);
  const [draft, setDraft] = useState('');
  const [awaiting, setAwaiting] = useState(false);
  const bodyRef = useRef(null);
  // Stick-to-bottom intent: true while the user is at/near the bottom, false
  // once they scroll up to review. Guards the autoscroll effect so a live run's
  // ~60fps liveText churn doesn't yank them back down mid-read. A ref (not
  // state) so scroll ticks don't re-render.
  const stickRef = useRef(true);

  // Aggregate the live streaming answer: the synthesized final if present,
  // otherwise the concatenated per-agent output as it arrives.
  const liveText = useMemo(() => {
    if (finalAnswer) return finalAnswer;
    const entries = Object.entries(responses || {}).filter(([, t]) => t);
    if (entries.length === 0) return '';
    if (entries.length === 1) return entries[0][1];
    return entries.map(([name, t]) => `**${name}**\n${t}`).join('\n\n');
  }, [finalAnswer, responses]);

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

  // When a live run settles (loading falls, text or error arrived), commit the
  // result into the transcript and stop showing the streaming block.
  useEffect(() => {
    if (!awaiting || loading) return;
    const text = error ? `⚠ ${error}` : liveText;
    if (!text) return;
    setMessages((m) => [...m, { id: `c${m.length}`, from: 'coordinator', text }]);
    setAwaiting(false);
  }, [awaiting, loading, error, liveText]);

  // Persist an in-editor code edit back into a committed message. Stable so
  // CoordinatorBody's React.memo isn't defeated by a fresh callback each render.
  // Updates the local transcript immediately, and — when the message is backed
  // by a history entry (has a runId) — writes the edit through to history.json
  // so it survives reload/session-switch. Messages without a runId (greeting,
  // or a live reply not yet re-loaded from history) update locally only.
  const editMessage = useCallback((id, newText) => {
    const target = messagesRef.current.find((msg) => msg.id === id);
    setMessages((m) => m.map((msg) => (msg.id === id ? { ...msg, text: newText } : msg)));
    // Persist through to history.json when this reply is backed by a server
    // entry. Fire-and-forget; failures are logged inside updateOrchestrateHistory.
    if (target?.runId) updateOrchestrateHistory({ runId: target.runId, result: newText });
  }, []);

  const send = useCallback(() => {
    const text = draft.trim();
    if (!text || awaiting) return;
    stickRef.current = true; // re-pin: the user wants to watch their new reply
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
  }, [draft, awaiting, onSubmit, patternName, agents.length]);

  // Start a fresh session: clear the live coordinator session (so a new
  // session_id is minted on the next prompt) and reset the transcript.
  const newSession = useCallback(() => {
    stickRef.current = true; // fresh transcript starts pinned to the bottom
    onClearSession?.();
    const next = session + 1;
    setSession(next);
    setMessages([greeting(next, patternName, agents.length)]);
    setDraft('');
    setAwaiting(false);
    setTab('session');
  }, [onClearSession, session, patternName, agents.length]);

  // Switch to a past session: rebuild the transcript from that session's runs
  // (prompt → user bubble, synthesized/agent output → coordinator bubble) and
  // re-point the live coordinator session so follow-up prompts continue it.
  const switchSession = useCallback((sessionId) => {
    const entries = (history || []).filter((e) => e._session_id === sessionId);
    if (entries.length === 0) return;
    stickRef.current = true; // rebuilt transcript starts pinned to the bottom
    const rebuilt = [greeting('history', patternName, agents.length)];
    entries.forEach((e, i) => {
      if (e.prompt) rebuilt.push({ id: `hu${i}`, from: 'user', text: e.prompt });
      const reply = entryToReply(e);
      // Carry the server key so in-editor edits of this reply can be persisted
      // back into history.json (see editMessage). Entries always have _run_id
      // now (stamped on append, backfilled on load).
      if (reply) rebuilt.push({ id: `hc${i}`, from: 'coordinator', text: reply, runId: e._run_id });
    });
    setMessages(rebuilt);
    setDraft('');
    setAwaiting(false);
    setTab('session');
    onSwitchSession?.(sessionId);
  }, [history, patternName, agents.length, onSwitchSession]);

  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  const roster = activeAgents.length > 0 ? activeAgents : agents;
  const liveLabel = online ? '↻ LIVE' : '○ OFFLINE';
  const deploying = launching || deployStatus === 'deploying';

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
      {/* patternName is the wizard CARD; activeMode is what the coordinator
          actually runs — a launched named graph runs as its own mode, so the
          two differ and only the second one governs the prompt. */}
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
          onPick={switchSession}
        />
        <button type="button" className="cf-btn cf-btn--light" onClick={onLaunch}
          disabled={!onLaunch || deploying || launched || agents.length === 0}>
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

      {/* Launch feedback: never fail silently — show progress while deploying and
          surface any launch error inline (mirrors the Configure screen). */}
      {deploying && (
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
                {currentSession?.sessionId ? ` · ${String(currentSession.sessionId).slice(0, 8)}` : ''}
              </p>
            </div>
            <span className="cf-context">🧠 Context: 128k</span>
          </div>
          <LivePathways
            agents={agents} edges={edges} loading={loading}
            responses={responses} stageOutputs={stageOutputs} caption={caption}
          />
          <div className="cf-session__body" ref={bodyRef} onScroll={onBodyScroll}>
            {messages.map((m) => (
              <div key={m.id} className={`cf-msg cf-msg--${m.from}`}>
                {m.from === 'coordinator' && <span className="cf-msg__avatar">☕</span>}
                <div className="cf-msg__col">
                  {m.from === 'coordinator' && <span className="cf-msg__who">Coordinator Team</span>}
                  <div className="cf-msg__bubble">
                    {m.from === 'coordinator'
                      ? <CoordinatorBody text={m.text} messageId={m.id} onEdit={editMessage} />
                      : m.text}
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
            <button type="button" className="cf-send" aria-label="Send" disabled={!draft.trim() || awaiting}
              onClick={send}>➤</button>
          </div>
        </div>
      ) : (
        <>
          <CoordinatorMemoryPanel risk={risk} kvReadings={kvReadings} />
          <WorkspaceAgents roster={roster} kvReadings={kvReadings} kvHistory={kvHistory} />
        </>
      )}
    </div>
  );
}
