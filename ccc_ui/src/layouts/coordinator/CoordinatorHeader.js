import React from 'react';

/** Brand header for the Coordinator wizard: coffee-cup mark + CofiSwarm wordmark. */
export default function CoordinatorHeader() {
  return (
    <header className="cf-header">
      <span className="cf-logo" aria-hidden="true">☕</span>
      <span className="cf-wordmark">
        <span className="cf-wordmark__name">CofiSwarm</span>
        <span className="cf-wordmark__tag">COORDINATOR</span>
      </span>
    </header>
  );
}
