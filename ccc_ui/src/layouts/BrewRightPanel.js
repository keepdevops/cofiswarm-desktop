import React from 'react';
import ModeRosterPanel from '../components/ModeRosterPanel';
import PresetsPanel from '../components/PresetsPanel';
import BrewPreviewPanel from './BrewPreviewPanel';
import BrewSessionTab from './BrewSessionTab';
import BrewAgentsTab from './BrewAgentsTab';
import BrewBroadcastTab from './BrewBroadcastTab';
import BrewRagTab from './BrewRagTab';
import BrewFilesTab from './BrewFilesTab';
import BrewMonitorPopout from './BrewMonitorPopout';

export const RIGHT_TABS = [
  ['session',  'Session'],
  ['agents',   'Agents'],
  ['modes',    'Modes'],
  ['brewcast', 'Live'],
  ['rag',      'RAG'],
  ['files',    'Files'],
];

export default function BrewRightPanel({
  deployed,
  rightTab,
  onTabChange,
  preview,
  session,
  agents,
  broadcast,
  rag,
  files,
  rolesByName,
  monitor,
  tabs = RIGHT_TABS,
  title,
  extraTabs = [],
}) {
  return (
    <div className="brew-panel brew-panel--right">
      <div className="brew-panel-header">
        <span className="brew-panel-title">{title || (deployed ? 'Session' : 'Live Preview')}</span>
        {deployed && monitor && (
          <div className="brew-panel-header-actions">
            <button
              type="button"
              className={`brew-monitor-trigger${monitor.showMonitor ? ' open' : ''}${monitor.online ? ' online' : ''}`}
              onClick={() => monitor.setShowMonitor(v => !v)}
              aria-expanded={monitor.showMonitor}
              title="KV cache and port pressure"
            >
              <span className={`brew-monitor-trigger-dot${monitor.online ? ' online' : ''}`} />
              MONITOR
            </button>
          </div>
        )}
      </div>

      {deployed && monitor && (
        <BrewMonitorPopout
          open={monitor.showMonitor} onClose={() => monitor.setShowMonitor(false)}
          online={monitor.online} kvReadings={monitor.kvReadings} kvFetchFailed={monitor.kvFetchFailed}
          activeAgents={monitor.activeAgents} engine={monitor.engine} excludedBreaker={monitor.excludedBreaker}
          cacheStatus={monitor.cacheStatus} onClearCache={monitor.onClearCache}
        />
      )}

      {!deployed ? (
        <BrewPreviewPanel {...preview} />
      ) : (
        <div className="brew-chat-panel">
          <div className="brew-right-tabs">
            {tabs.map(([id, label]) => (
              <button key={id} type="button"
                className={`brew-right-tab${rightTab === id ? ' active' : ''}`}
                onClick={() => onTabChange(id)}
              >{label}</button>
            ))}
          </div>

          {rightTab === 'session' && <BrewSessionTab {...session} />}
          {rightTab === 'agents' && <BrewAgentsTab {...agents} rolesByName={rolesByName} />}
          {rightTab === 'modes' && (
            <div className="brew-modes-tab brew-modes-scroll">
              <ModeRosterPanel />
              <PresetsPanel />
            </div>
          )}
          {rightTab === 'brewcast' && <BrewBroadcastTab {...broadcast} rolesByName={rolesByName} />}
          {rightTab === 'rag' && <BrewRagTab {...rag} />}
          {rightTab === 'files' && <BrewFilesTab {...files} />}
          {extraTabs.map(t => (rightTab === t.id
            ? <React.Fragment key={t.id}>{t.node}</React.Fragment> : null))}
        </div>
      )}
    </div>
  );
}
