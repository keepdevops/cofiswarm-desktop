import React from 'react';

/**
 * Indeterminate progress bar shown while the swarm is launching. First-load
 * time is genuinely unknown (models stream from disk, MLX can take minutes), so
 * an animated indeterminate bar is more honest than a fake percentage. Replaces
 * the old plain "Starting llama-server servers…" status line.
 */
export default function DeployProgress({
  label = 'Starting servers…',
  sub = 'First load can take a few minutes.',
}) {
  return (
    <div className="cf-progress" role="progressbar" aria-label={label} aria-busy="true">
      <div className="cf-progress__track"><div className="cf-progress__bar" /></div>
      <p className="cf-progress__label">
        {label}
        {sub && <span className="cf-progress__sub"> · {sub}</span>}
      </p>
    </div>
  );
}
