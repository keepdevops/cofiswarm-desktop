import React from 'react';

/** Agent edits that are saved in this browser but not running yet. */
export default function PendingEditsNotice({ count, onDiscard }) {
  if (!count) return null;
  return (
    <p className="cf-pending" role="status">
      <span>{count} agent edit{count === 1 ? '' : 's'} pending. Launch to apply.</span>
      <button type="button" className="cf-link" onClick={onDiscard}>Discard</button>
    </p>
  );
}
