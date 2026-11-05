import React from 'react';

/**
 * The Configure step's roster banner: loading, a failed load, or an empty
 * roster with the reason it is empty. Renders nothing for a populated roster.
 */
export default function RosterStatus({ rosterReady, loadError, agentCount, online }) {
  if (!rosterReady) {
    return <p className="cf-configure__sub" role="status">Loading roster…</p>;
  }
  if (loadError) {
    return (
      <p className="cf-deploy-status cf-deploy-status--error" role="alert">
        Roster load failed: {loadError}
      </p>
    );
  }
  if (agentCount) return null;
  return (
    <p className="cf-configure__sub" role="status">
      {online
        ? 'swarm-config has no agents. Add one below, or install a roster profile.'
        : 'Coordinator offline, so there is no roster to show. Start the stack with ./ccc_scripts/brewctl up.'}
    </p>
  );
}
