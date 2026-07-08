import React from 'react';

/** Brand header for the Coordinator wizard: Coficube mark + CofiSwarm
 *  wordmark, a live/offline dot + label reflecting coordinator reachability,
 *  and a light/dark theme toggle. */
export default function CoordinatorHeader({ online, theme, onSetTheme, showStatus = true }) {
  const isLight = theme === 'light';
  const next = isLight ? 'dark' : 'light';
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
      {showStatus && (
        <span className="cf-status">
          <span className={`cf-status-dot${online ? ' cf-status-dot--on' : ''}`} aria-hidden="true" />
          <span className="cf-status__label">{online ? 'Online' : 'Offline'}</span>
        </span>
      )}
      {onSetTheme && (
        <button
          type="button"
          className="cf-theme-toggle"
          onClick={() => onSetTheme(next)}
          aria-label={`Switch to ${next} theme`}
          title={`Switch to ${next} theme`}
        >
          {isLight ? '☾' : '☀'}
        </button>
      )}
    </header>
  );
}
