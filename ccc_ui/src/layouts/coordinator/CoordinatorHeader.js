import React from 'react';

/** Brand header for the Coordinator wizard: coffee-cup mark + CofiSwarm
 *  wordmark, with a live/offline dot reflecting coordinator reachability. */
export default function CoordinatorHeader({ online }) {
  return (
    <header className="cf-header">
      <span className="cf-logo" aria-hidden="true">☕</span>
      <span className="cf-wordmark">
        <span className="cf-wordmark__name">CofiSwarm</span>
        <span className="cf-wordmark__tag">COORDINATOR</span>
      </span>
      <span className={`cf-status-dot${online ? ' cf-status-dot--on' : ''}`}
        title={online ? 'Coordinator online' : 'Coordinator offline'} aria-hidden="true" />
    </header>
  );
}
