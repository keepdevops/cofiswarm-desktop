import React, { useState } from 'react';
import BrewRightPanel from './BrewRightPanel';
import BrewMonitorStats from './BrewMonitorStats';
import SwarmForgeAgentList from './SwarmForgeAgentList';
import SwarmForgeIconRail from './SwarmForgeIconRail';
import SwarmForgeQuickStart from './SwarmForgeQuickStart';
import { useQuickStartResize } from './useQuickStartResize';

function StatusBar({ online, activeAgents, activeMode, agentErrors, lastMeta, loading }) {
  const wallMs = lastMeta?.wall_ms;
  const errorCount = Object.keys(agentErrors || {}).length;
  return (
    <footer className="swf-statusbar">
      <span className={`swf-status-dot${online ? ' online' : ''}`} />
      <span className="swf-status-item">{online ? 'ONLINE' : 'OFFLINE'}</span>
      <span className="swf-status-sep" />
      <span className="swf-status-item">Coordinator: <strong>{activeMode || '—'}</strong></span>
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

export default function SwarmForgeBody({
  brewConfig, configExtras, right, actions,
  activeAgents, responses, agentErrors, loading, lastMeta, activeMode,
  flatPickAgent, onPickFlatAgent, online, rolesByName,
  modes, onModeChange, warningsByMode,
}) {
  // The center is a single tabbed workspace: Agents (live list) + the former
  // Session menu items (Session/Modes/Live/RAG/Files). Local tab state keeps
  // the default on Agents instead of auto-switching mid-run.
  // Use 'roster' (not 'agents') to avoid colliding with BrewRightPanel's
  // built-in 'agents' → BrewAgentsTab case, which would double-render.
  const [centerTab, setCenterTab] = useState('roster');
  const { width: qsWidth, startDrag } = useQuickStartResize();

  // Click an agent row (or its Edit button) to open the Role Editor.
  const onEditAgent = (name) => {
    const role = rolesByName[name];
    if (role) brewConfig.setEditingAgent(role);
  };

  const centerTabs = [['roster', 'Agents'], ...(right.tabs || []), ['monitor', 'Monitor']];
  const agentsNode = activeAgents.length === 0 ? (
    <div className="swf-empty">Launch a swarm from Quick Start to see live agent activity.</div>
  ) : (
    <SwarmForgeAgentList
      activeAgents={activeAgents}
      responses={responses}
      agentErrors={agentErrors}
      loading={loading}
      timings={lastMeta?.timings || {}}
      flatPickMode={activeMode === 'flat'}
      pickedFlatAgent={flatPickAgent}
      onPickFlatAgent={onPickFlatAgent}
      rolesByName={rolesByName}
      onEditAgent={onEditAgent}
    />
  );

  return (
    <div className="swf-shell">
      <div className="swf-columns">
        <SwarmForgeIconRail {...actions} />

        {/* Quick Start — preset-first launch panel (resizable) */}
        <aside className="swf-col swf-col--quickstart" style={{ width: qsWidth }}>
          <SwarmForgeQuickStart
            brewConfig={brewConfig}
            deploy={configExtras.deploy}
            status={configExtras.status}
            modes={modes}
            activeMode={activeMode}
            onModeChange={onModeChange}
            warningsByMode={warningsByMode}
          />
        </aside>

        <div className="swf-divider" role="separator" aria-orientation="vertical"
          aria-label="Resize Quick Start panel" onMouseDown={startDrag} />

        {/* Center — tabbed Orchestration workspace */}
        <main className="swf-col swf-col--center">
          <BrewRightPanel
            {...right}
            monitor={undefined}
            title={`Orchestration · ${activeMode || '—'}`}
            tabs={centerTabs}
            rightTab={centerTab}
            onTabChange={setCenterTab}
            extraTabs={[
              { id: 'roster', node: agentsNode },
              { id: 'monitor', node: <BrewMonitorStats {...right.monitor} /> },
            ]}
          />
        </main>
      </div>

      <StatusBar
        online={online} activeAgents={activeAgents} activeMode={activeMode}
        agentErrors={agentErrors} lastMeta={lastMeta} loading={loading}
      />
    </div>
  );
}
