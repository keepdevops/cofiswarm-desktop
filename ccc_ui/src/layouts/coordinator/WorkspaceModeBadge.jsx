import React from 'react';

/**
 * Marks an active graph mode in the Workspace sub-header. Graph-ness comes from
 * /api/modes (`kind`), never inferred from the mode name, which would drift.
 * Renders nothing for built-in modes and for modes not yet listed.
 */
export default function WorkspaceModeBadge({ modes = [], activeMode = null }) {
  const info = modes.find((m) => m.name === activeMode);
  if (info?.kind !== 'graph') return null;
  const base = info.base_mode || 'cascade';
  return (
    <span className="cf-workspace__graph"
      title="This mode runs the drawn graph, not a built-in mode">
      ◆ graph ({base} base)
    </span>
  );
}
