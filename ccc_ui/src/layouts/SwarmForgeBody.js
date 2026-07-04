import React from 'react';
import BrewConfigPanel from './BrewConfigPanel';
import BrewRightPanel from './BrewRightPanel';
import BrewAgentGrid from './BrewAgentGrid';

function StatusBar({ online, activeAgents, activeMode, agentErrors, lastMeta, loading }) {
  const wallMs = lastMeta?.wall_ms;
  const errorCount = Object.keys(agentErrors || {}).length;
  return (
    <footer className="swf-statusbar">
      <span className={`swf-status-dot${online ? ' online' : ''}`} />
      <span className="swf-status-item">{online ? 'ONLINE' : 'OFFLINE'}</span>
      <span className="swf-status-sep" />
      <span className="swf-status-item">Mode: <strong>{activeMode || '—'}</strong></span>
      <span className="swf-status-item">Agents: <strong>{activeAgents.length}</strong></span>
      <span className="swf-status-item">
        Wall: <strong>{typeof wallMs === 'number' ? `${(wallMs / 1000).toFixed(1)}s` : '—'}</strong>
      </span>
      <span className={`swf-status-item${errorCount ? ' swf-status-item--err' : ''}`}>
        Errors: <strong>{errorCount}</strong>
      </span>
      {loading && <span className="swf-status-item swf-status-item--live">● running</span>}
    </footer>
  );
}

function Divider({ side, onMouseDown }) {
  return (
    <div
      className="swf-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side} panel`}
      onMouseDown={onMouseDown}
    />
  );
}

export default function SwarmForgeBody({
  panels, brewConfig, configExtras, right,
  activeAgents, responses, agentErrors, loading, lastMeta, activeMode,
  flatPickAgent, onPickFlatAgent, onSaveCode, online, rolesByName,
}) {
  const { widths, collapsed, startDrag, toggle } = panels;
  const leftW = collapsed.left ? 40 : widths.left;
  const rightW = collapsed.right ? 40 : widths.right;

  return (
    <div className="swf-shell">
      <div className="swf-columns">
        {/* Left — Configure */}
        <aside className="swf-col swf-col--left" style={{ width: leftW }}>
          <div className="swf-col-head">
            <span className="swf-col-title">{collapsed.left ? '⚙' : 'Configure'}</span>
            <button className="swf-collapse-btn" onClick={() => toggle('left')}
              aria-label="Collapse configure panel">{collapsed.left ? '›' : '‹'}</button>
          </div>
          {!collapsed.left && (
            <div className="swf-col-body swf-col-body--config brew-body brew-body--full">
              <BrewConfigPanel {...brewConfig} {...configExtras} />
            </div>
          )}
        </aside>

        {!collapsed.left && <Divider side="left" onMouseDown={startDrag('left')} />}

        {/* Center — Live orchestration */}
        <main className="swf-col swf-col--center">
          <div className="swf-canvas-head">
            <span className="swf-canvas-title">Orchestration · {activeMode || '—'}</span>
            <span className="swf-canvas-sub">{activeAgents.length} agents live</span>
          </div>
          <div className="swf-canvas-body">
            {activeAgents.length === 0 ? (
              <div className="swf-empty">Launch a swarm from Configure to see live agent activity.</div>
            ) : (
              <BrewAgentGrid
                activeAgents={activeAgents}
                responses={responses}
                agentErrors={agentErrors}
                loading={loading}
                timings={lastMeta?.timings || {}}
                flatPickMode={activeMode === 'flat'}
                pickedFlatAgent={flatPickAgent}
                onPickFlatAgent={onPickFlatAgent}
                rolesByName={rolesByName}
                onSaveCode={onSaveCode}
              />
            )}
          </div>
        </main>

        {!collapsed.right && <Divider side="right" onMouseDown={startDrag('right')} />}

        {/* Right — Context / Details */}
        <aside className="swf-col swf-col--right" style={{ width: rightW }}>
          <div className="swf-col-head">
            <button className="swf-collapse-btn" onClick={() => toggle('right')}
              aria-label="Collapse context panel">{collapsed.right ? '‹' : '›'}</button>
            <span className="swf-col-title">{collapsed.right ? 'ℹ' : 'Context'}</span>
          </div>
          {!collapsed.right && (
            <div className="swf-col-body">
              <BrewRightPanel {...right} />
            </div>
          )}
        </aside>
      </div>

      <StatusBar
        online={online} activeAgents={activeAgents} activeMode={activeMode}
        agentErrors={agentErrors} lastMeta={lastMeta} loading={loading}
      />
    </div>
  );
}
