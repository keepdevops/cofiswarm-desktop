import React, { useState, useCallback, useRef, useEffect } from 'react';

/**
 * Step 3 — "Workspace". A live session view with a Session / Agents tab pair
 * and a chat composer. Self-contained demo state: the coordinator team echoes
 * a scripted acknowledgement so the async send always yields visible feedback.
 */
export default function Workspace({ patternName, agents, onConfigure }) {
  const [tab, setTab] = useState('session');
  const [messages, setMessages] = useState([{
    id: 'greet', from: 'coordinator',
    text: `Hello! I'm running the ${patternName} architecture. ${agents.length} specialized agents are ready.`,
  }]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const bodyRef = useRef(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [messages]);

  const send = useCallback(() => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setMessages((m) => [...m, { id: `u${m.length}`, from: 'user', text }]);
    setDraft('');
    try {
      setMessages((m) => [...m, {
        id: `c${m.length}`, from: 'coordinator',
        text: `Routing your request through the ${patternName} pattern across ${agents.length} agents…`,
      }]);
    } catch (err) {
      console.error('Workspace: failed to append coordinator reply:', err);
    } finally {
      setSending(false);
    }
  }, [draft, sending, patternName, agents.length]);

  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };

  return (
    <div className="cf-screen cf-workspace">
      <div className="cf-workspace__top">
        <div>
          <h1 className="cf-workspace__title">
            Workspace <span className="cf-live">↻ LIVE</span>
          </h1>
          <p className="cf-workspace__sub">{patternName}</p>
        </div>
        <div className="cf-configure__actions">
          <button type="button" className="cf-btn cf-btn--ghost" onClick={onConfigure}>
            <span aria-hidden="true">‹</span> Configure Pattern
          </button>
          <button type="button" className="cf-btn cf-btn--ghost">+ New Session</button>
        </div>
      </div>

      <div className="cf-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'session'}
          className={`cf-tab${tab === 'session' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('session')}>💬 Session</button>
        <button type="button" role="tab" aria-selected={tab === 'agents'}
          className={`cf-tab${tab === 'agents' ? ' cf-tab--active' : ''}`}
          onClick={() => setTab('agents')}>👥 Agents <span className="cf-count">{agents.length}</span></button>
      </div>

      {tab === 'session' ? (
        <div className="cf-session">
          <div className="cf-session__head">
            <div>
              <h2 className="cf-session__title">Research &amp; Strategy Session</h2>
              <p className="cf-session__sub">Multi-agent orchestration active</p>
            </div>
            <span className="cf-context">🧠 Context: 128k</span>
          </div>
          <div className="cf-session__body" ref={bodyRef}>
            {messages.map((m) => (
              <div key={m.id} className={`cf-msg cf-msg--${m.from}`}>
                {m.from === 'coordinator' && <span className="cf-msg__avatar">☕</span>}
                <div className="cf-msg__col">
                  {m.from === 'coordinator' && <span className="cf-msg__who">Coordinator Team</span>}
                  <div className="cf-msg__bubble">{m.text}</div>
                </div>
              </div>
            ))}
          </div>
          <div className="cf-composer">
            <input className="cf-input cf-composer__input" placeholder="Ask the coordinator team anything…"
              value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} />
            <button type="button" className="cf-send" aria-label="Send" disabled={!draft.trim() || sending}
              onClick={send}>➤</button>
          </div>
        </div>
      ) : (
        <ul className="cf-agentcards">
          {agents.map((a) => (
            <li key={a.id} className="cf-agentcard">
              <span className="cf-agentcard__name">{a.name}</span>
              <span className="cf-agentcard__model">{a.model}</span>
              <span className="cf-agentcard__role">{a.role}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
