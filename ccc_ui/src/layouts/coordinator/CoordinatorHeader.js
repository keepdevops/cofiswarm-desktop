import React from 'react';

/** Brand header for the Coordinator wizard: Coficube mark + CofiSwarm
 *  wordmark and a light/dark theme toggle. */
export default function CoordinatorHeader({ theme, onSetTheme, onOpenHelp }) {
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
      {onOpenHelp && (
        <button
          type="button"
          className="cf-theme-toggle"
          onClick={onOpenHelp}
          aria-label="Help"
          title="Help — workspace prompt workflow"
        >
          ?
        </button>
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
