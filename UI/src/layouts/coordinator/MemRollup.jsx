import React, { useState } from 'react';

/**
 * One summary line. The table and notes stay inside until the line is opened.
 * `titleAs` is h3 for a panel and span for a server row inside one.
 *
 * The open flag is ours. A flex row inside summary, with the marker hidden,
 * does not run the browser's own toggle.
 */
export default function MemRollup({
  title, summary, children, titleAs: Title = 'h3', className = '', stale = false, busy = false,
}) {
  const [open, setOpen] = useState(false);
  const cls = className ? `cf-mem__roll ${className}` : 'cf-mem__roll';
  const toggle = (e) => {
    e.preventDefault();
    setOpen((v) => !v);
  };
  return (
    <details className={cls} open={open}>
      <summary className={`cf-mem__summary${stale ? ' cf-mem--stale' : ''}`}
        aria-busy={busy ? 'true' : undefined} onClick={toggle}>
        <span className="cf-mem__head">
          <Title className="cf-mem__title">{title}</Title>
          {summary != null && <span className="cf-mem__proj">{summary}</span>}
        </span>
      </summary>
      {children}
    </details>
  );
}
