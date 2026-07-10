import React, { useState, useEffect } from 'react';
import { routingNoteFor, allowListGap } from './routingNotes';
import { PATTERN_TO_MODE } from './coordinatorData';
import { fetchModeAgents } from '../../api/modesApi';

// Render a short note string with inline `code` and **bold** markup into React
// nodes — avoids pulling a full markdown renderer for one paragraph. Any token
// that doesn't match a span is emitted as plain text, so unknown input degrades
// to visible text rather than being dropped.
function renderInline(text) {
  const parts = String(text).split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((seg, i) => {
    if (seg.startsWith('`') && seg.endsWith('`')) {
      return <code key={i} className="cf-note__code">{seg.slice(1, -1)}</code>;
    }
    if (seg.startsWith('**') && seg.endsWith('**')) {
      return <strong key={i}>{seg.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={i}>{seg}</React.Fragment>;
  });
}

/**
 * Popup shown when a Coordinator pattern is selected. Documents which of the
 * three `synthesis`-tagged agents the pattern's base mode actually routes to —
 * the verified scout / mlx-scout finding (see docs/synthesis-routing.md) — and
 * flags any roster agent the pattern's topology leaves UNREACHABLE (deployed,
 * costing RAM, but never invoked). It also fetches the base mode's server-side
 * `agents` allow-list and flags any roster agent that list would exclude — the
 * second way an agent goes uninvoked (cascade/pipeline restrict the fan-out to a
 * named subset). `agents` is the live wizard roster; `patternId` null closes it.
 * `fetchAllowList` is injectable for tests (defaults to the real endpoint).
 */
export default function PatternRoutingModal({
  patternId, agents = [], edges = null, onClose, fetchAllowList = fetchModeAgents,
}) {
  // { list, synthesizer } once fetched, null while loading/absent. Keyed on
  // patternId so switching patterns re-checks the right base mode.
  const [allow, setAllow] = useState(null);
  const [allowErr, setAllowErr] = useState(false);

  useEffect(() => {
    setAllow(null);
    setAllowErr(false);
    if (!patternId) return undefined;
    const mode = PATTERN_TO_MODE[patternId];
    if (!mode || typeof fetchAllowList !== 'function') return undefined;
    let cancelled = false;
    // Wrap in Promise.resolve so a sync/undefined return from an injected or
    // mocked fetch can't throw on `.then`.
    Promise.resolve(fetchAllowList(mode))
      .then((data) => {
        if (cancelled) return;
        setAllow({
          list: Array.isArray(data?.agents) ? data.agents : [],
          synthesizer: typeof data?.synthesizer === 'string' ? data.synthesizer : null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        // Offline / 404 — surface a soft note rather than failing silently.
        console.error('PatternRoutingModal: allow-list fetch failed:', err);
        setAllowErr(true);
      });
    return () => { cancelled = true; };
  }, [patternId, fetchAllowList]);

  if (!patternId) return null;
  const note = routingNoteFor(patternId, agents, edges);
  const { broadcast, unreachable } = note.reach;
  const excluded = allow ? allowListGap(agents, allow.list, allow.synthesizer) : [];

  return (
    <div className="cf-modal-backdrop" onClick={onClose}>
      <div
        className="cf-modal cf-note-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Synthesizer routing for ${note.patternName}`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="cf-modal__title">
          {note.patternName} <span className="cf-note__mode">base mode: {note.mode}</span>
        </h2>

        <div className={`cf-note cf-note--${note.tone}`}>
          <span className="cf-note__badge">
            {note.reaches ? 'Routes to scout / mlx-scout' : 'Does not route to scout / mlx-scout'}
          </span>
          <p className="cf-note__detail">{renderInline(note.detail)}</p>
        </div>

        {unreachable.length > 0 && (
          <div className="cf-note cf-note--warn" role="alert">
            <span className="cf-note__badge">
              {unreachable.length} agent{unreachable.length > 1 ? 's' : ''} unreachable in this pattern
            </span>
            <p className="cf-note__detail">
              {renderInline('Deployed but **never invoked** — no edge in this topology wires ')}
              {unreachable.map((a, i) => (
                <React.Fragment key={a.id}>
                  {i > 0 ? ', ' : ''}
                  <code className="cf-note__code">{a.name || a.id}</code>
                </React.Fragment>
              ))}
              {renderInline('. They still hold their model weights in RAM. Add an inbound edge on the graph, or drop them from the roster.')}
            </p>
          </div>
        )}
        {excluded.length > 0 && (
          <div className="cf-note cf-note--warn" role="alert">
            <span className="cf-note__badge">
              {excluded.length} agent{excluded.length > 1 ? 's' : ''} excluded by the {note.mode} allow-list
            </span>
            <p className="cf-note__detail">
              {renderInline(`The live \`${note.mode}\` mode restricts the run to a named subset, so `)}
              {excluded.map((a, i) => (
                <React.Fragment key={a.id || a.name}>
                  {i > 0 ? ', ' : ''}
                  <code className="cf-note__code">{a.name || a.id}</code>
                </React.Fragment>
              ))}
              {renderInline(' won’t be invoked even though deployed. Add them to the mode’s agent list to include them.')}
            </p>
          </div>
        )}
        {allowErr && (
          <p className="cf-field__hint">
            Couldn’t reach the coordinator to check the {note.mode} allow-list — showing topology reachability only.
          </p>
        )}
        {broadcast && excluded.length === 0 && (
          <p className="cf-field__hint">
            This pattern broadcasts to every agent — all {agents.filter(Boolean).length || 'roster'} agents are invoked, none are stranded.
          </p>
        )}

        <p className="cf-field__label cf-note__heading">Synthesis-tagged agents</p>
        <table className="cf-note__table">
          <thead>
            <tr><th>Agent</th><th>Port · Model</th><th>Status</th></tr>
          </thead>
          <tbody>
            {note.agents.map((a) => (
              <tr key={a.name}>
                <td><code className="cf-note__code">{a.name}</code></td>
                <td>:{a.port} · {a.model}</td>
                <td>{a.role}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <p className="cf-field__hint">
          Full write-up: docs/synthesis-routing.md · scout + mlx-scout hold ~3.5 GB idle
          and are safe to drop from the roster for cascade / pipeline / router.
        </p>

        <div className="cf-modal__actions">
          <button type="button" className="cf-btn cf-btn--primary" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
