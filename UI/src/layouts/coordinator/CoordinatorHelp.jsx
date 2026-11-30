import React from 'react';
import useDialogDismiss from '../../hooks/useDialogDismiss';

const STEPS = [
  ['1. Coordinator graph', 'pattern template draws directed pathways on the canvas'],
  ['2. Workspace Prompt', 'Messages tab keeps the pathways; the speaking agent lights'],
  ['3. Launch Agent Swarm', 'POST /api/configure via proxy :3002'],
  ['4. Wait for toasts', 'launching → Swarm online (2s poll, 90s cap)'],
  ['5. Intelligent prompt', 'composer → onSubmit (disabled while awaiting)'],
  ['6. View results', 'SSE tokens → Coordinator Team'],
  ['7. Measure KV', 'Live Statistics · GET /api/pressure every 1s'],
];

const HOPS = [
  ['Composer', 'Workspace.jsx', 'Append user bubble; onSubmit(text, 0.7) is the sampling temperature for this run'],
  ['Submit', 'useSubmitHandlers.js', 'Attach max KV as kv_pressure'],
  ['Stream', 'POST :3002/api/architect/stream', 'Proxy → coordinator :8000'],
  ['Dispatch', 'architect_stream.cpp', 'Named temperature, then RAG, roster, adaptive max_select'],
  ['Agents', 'llama / MLX / vLLM', 'token · agent_done · metrics · rag'],
];

/**
 * In-app help for the coordinator wizard. Opens from the header ? control.
 * Operator path matches docs/HELP.md § Workspace prompt workflow.
 */
export default function CoordinatorHelp({ open, onClose }) {
  const dialogRef = useDialogDismiss(!!open, onClose);
  if (!open) return null;
  return (
    <div className="help-overlay" role="dialog" aria-modal="true" aria-labelledby="cf-help-title" onClick={onClose}>
      <div className="help-modal cf-help-modal" ref={dialogRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="cf-help-head">
          <h2 id="cf-help-title">Workspace prompt — end to end</h2>
          <button type="button" className="cf-help-close" onClick={onClose} aria-label="Close help">×</button>
        </div>
        <p className="cf-help-lede">
          Wait for <strong>Swarm online</strong> (or LIVE) before sending a prompt.
          Then type in Workspace Prompt, watch Coordinator Team stream, and measure KV on Live Statistics.
        </p>
        <ol className="cf-help-flow">
          {STEPS.map(([title, sub]) => (
            <li key={title}><strong>{title}</strong><span>{sub}</span></li>
          ))}
        </ol>
        <p className="cf-help-path">
          UI :3000 → proxy :3002 → coordinator :8000 → active mode → agent backends
        </p>
        <table className="cf-help-table">
          <thead>
            <tr><th>Hop</th><th>Where</th><th>What</th></tr>
          </thead>
          <tbody>
            {HOPS.map(([hop, where, what]) => (
              <tr key={hop}><td>{hop}</td><td><code>{where}</code></td><td>{what}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="cf-help-kv">
          KV &gt; 0.70 shrinks max_select by 1; &gt; 0.85 (or overrun) by 2.
          Clear cache from Live Statistics.
        </p>
      </div>
    </div>
  );
}
