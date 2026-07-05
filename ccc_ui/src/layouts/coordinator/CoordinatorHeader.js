import React from 'react';

/** Brand header for the Coordinator wizard: Coficube mark + CofiSwarm
 *  wordmark, with a live/offline dot + label reflecting coordinator reachability. */
export default function CoordinatorHeader({ online }) {
  return (
    <header className="cf-header">
      <img
        src={`${process.env.PUBLIC_URL || ''}/coficube.png`}
        alt="Coficube"
        className="cf-logo-img"
        draggable={false}
      />
      <span className="cf-wordmark">
        <span className="cf-wordmark__name">CofiSwarm</span>
        <span className="cf-wordmark__tag">COORDINATOR</span>
      </span>
      <span className="cf-status">
        <span className={`cf-status-dot${online ? ' cf-status-dot--on' : ''}`} aria-hidden="true" />
        <span className="cf-status__label">{online ? 'Online' : 'Offline'}</span>
      </span>
    </header>
  );
}
