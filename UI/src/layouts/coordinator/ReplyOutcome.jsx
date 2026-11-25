import React, { useEffect, useRef, useState } from 'react';
import { isRefusedStatus, setRunOutcome } from '../../api/client';
import './ReplyOutcome.css';

// Votes being saved, by run id. They outlive their buttons: switching session or
// tab unmounts a reply, and showing it again must not allow a second vote that
// could overtake the first.
const inFlight = new Map();

// Votes that failed, by run id, until their reply shows it or is voted on again.
const failures = new Map();

const failureKind = (err) => {
  if (err?.status === 404) return 'gone'; // the run is not in history: no retry can help
  return isRefusedStatus(err?.status) ? 'refused' : 'unknown';
};

function startSave(runId, verdict, before) {
  const save = { verdict, listeners: new Set() };
  failures.delete(runId);
  save.done = setRunOutcome(runId, verdict).then(
    ({ outcome }) => {
      save.listeners.forEach((listener) => {
        try { listener(runId, outcome); } catch (err) {
          console.error(`ReplyOutcome: reporting the vote on ${runId} failed:`, err);
        }
      });
      return { kind: 'saved', verdict };
    },
    (err) => {
      console.error(`ReplyOutcome: the vote on ${runId} was not saved:`, err);
      const note = { kind: failureKind(err), verdict: before };
      failures.set(runId, note);
      return note;
    },
  ).finally(() => inFlight.delete(runId));
  inFlight.set(runId, save);
  return save;
}

const FAILED_TEXT = {
  refused: '⚠ Not saved, click again',
  unknown: '⚠ Unconfirmed, click again',
  gone: '⚠ This run is no longer in history',
};
const BUTTONS = [['up', 'Good answer', '👍'], ['down', 'Bad answer', '👎']];

function Votes({ runId, verdict, onChange }) {
  const [save, setSave] = useState(() => inFlight.get(runId) ?? null);
  // How the last save ended: { kind, verdict }. It holds only while the stored verdict
  // is the one it left, so it is never shown beside a vote that changed since, and a
  // retry always sends the verdict that failed.
  const [result, setResult] = useState(() => failures.get(runId) ?? null);
  const clickedRef = useRef(null);

  useEffect(() => {
    if (!save) return undefined;
    let mounted = true;
    if (onChange) save.listeners.add(onChange);
    save.done.then((note) => {
      if (!mounted) return;
      failures.delete(runId);
      setResult(note);
      setSave(null);
    });
    return () => { mounted = false; };
  }, [save, onChange, runId]);

  useEffect(() => { failures.delete(runId); }, [runId]); // taken into `result`

  useEffect(() => {
    setResult((note) => (note && note.verdict !== verdict ? null : note));
  }, [verdict]);

  // Disabling the focused button drops keyboard focus; give it back.
  useEffect(() => {
    if (save || !clickedRef.current) return;
    if (document.activeElement === document.body) clickedRef.current.focus({ preventScroll: true });
    clickedRef.current = null;
  }, [save]);

  const vote = (next, button) => {
    clickedRef.current = document.activeElement === button ? button : null;
    setResult(null);
    setSave(inFlight.get(runId) ?? startSave(runId, next, verdict));
  };

  const note = !save && result?.verdict === verdict ? result.kind : null;
  const shown = save ? save.verdict : verdict;
  return (
    <div className="cf-outcome">
      {BUTTONS.map(([value, name, icon]) => (
        <button key={value} type="button" className="cf-outcome__btn" aria-label={name} title={name}
          aria-pressed={shown === value} disabled={Boolean(save)}
          onClick={(e) => vote(shown === value ? null : value, e.currentTarget)}>
          <span aria-hidden="true">{icon}</span>
        </button>
      ))}
      <span className="cf-outcome__note" role="status">
        {save ? 'Saving…' : note === 'saved' ? 'Saved' : ''}
      </span>
      {FAILED_TEXT[note] && (
        <span className="cf-outcome__note cf-outcome__note--error" role="alert">{FAILED_TEXT[note]}</span>
      )}
    </div>
  );
}

/**
 * Thumbs for one stored run. `onChange(runId, verdict)` is called once the vote
 * is stored, even if the reply is no longer shown. Keyed by run, because a
 * message slot can be reused for another session's run.
 */
function ReplyOutcome({ runId, verdict = null, onChange }) {
  if (!runId) return null;
  return <Votes key={runId} runId={runId} verdict={verdict} onChange={onChange} />;
}

export default React.memo(ReplyOutcome);
