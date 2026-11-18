import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { shortSessionId } from './workspaceSession';

/**
 * Dropdown that lists the distinct coordinator sessions found in the run
 * history and lets the user switch back to one. History is a flat list of runs
 * (each carries `_session_id`); we collapse it to one entry per session, most
 * recent first, labelled by that session's first prompt. Picking one calls
 * onPick(sessionId) — the Workspace rebuilds its transcript from that session's
 * runs and re-points the live coordinator session.
 *
 * Opening the list calls onOpen() to reload history, so runs from another tab
 * or the API show up without a page reload.
 */
export default function SessionSwitcher({ history = [], currentSessionId, onPick, onOpen }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  const sessions = useMemo(() => {
    const map = new Map();
    for (const e of history) {
      const sid = e?._session_id;
      if (!sid) continue;
      if (!map.has(sid)) {
        map.set(sid, { sessionId: sid, prompt: e.prompt || '', timestamp: e.timestamp, runs: 0 });
      }
      const s = map.get(sid);
      s.runs += 1;
      if (e.timestamp) s.timestamp = e.timestamp; // keep the latest run's time
    }
    return Array.from(map.values()).reverse(); // most recent session first
  }, [history]);

  // Close on outside click / Escape so the menu never gets stranded open.
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onEsc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const toggle = useCallback(() => {
    if (!open && onOpen) {
      const failed = (err) => console.error('SessionSwitcher: reloading history failed:', err);
      try { Promise.resolve(onOpen()).catch(failed); } catch (err) { failed(err); }
    }
    setOpen((o) => !o);
  }, [open, onOpen]);

  const pick = useCallback((sid) => {
    setOpen(false);
    onPick?.(sid);
  }, [onPick]);

  if (sessions.length === 0) return null;

  return (
    <div className="cf-sessions" ref={wrapRef}>
      <button
        type="button"
        className="cf-btn cf-btn--ghost"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggle}
      >
        ⟲ Prompt History <span className="cf-count">{sessions.length}</span>
      </button>
      {open && (
        <ul className="cf-sessions__menu" role="listbox" aria-label="Past sessions">
          {sessions.map((s) => (
            <li key={s.sessionId} role="option" aria-selected={s.sessionId === currentSessionId}>
              <button
                type="button"
                className={`cf-sessions__item${s.sessionId === currentSessionId ? ' cf-sessions__item--active' : ''}`}
                onClick={() => pick(s.sessionId)}
              >
                <span className="cf-sessions__prompt">
                  {s.prompt ? `${s.prompt.slice(0, 48)}${s.prompt.length > 48 ? '…' : ''}` : shortSessionId(s.sessionId)}
                </span>
                <span className="cf-sessions__meta">
                  {shortSessionId(s.sessionId)} · {s.runs} run{s.runs === 1 ? '' : 's'}
                  {s.timestamp ? ` · ${new Date(s.timestamp).toLocaleTimeString()}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
