import React from 'react';

// Minimal inline icons (stroke = currentColor so they follow theme tokens).
const I = {
  dashboard: 'M4 13h7V4H4v9Zm0 7h7v-5H4v5Zm9 0h7V11h-7v9Zm0-16v5h7V4h-7Z',
  configure: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2l-.4-2.6H9.5l-.4 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.06-.4.1-.8.1-1.2Z',
  history: 'M13 3a9 9 0 1 0 8.9 10.5M13 3v6h6M13 3a9 9 0 0 1 0 0M12 8v5l3 2',
  rag: 'M4 5c0-1 1-2 3-2h4v16H7c-2 0-3 1-3 2V5Zm16 0c0-1-1-2-3-2h-4v16h4c2 0 3 1 3 2V5Z',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-7v.5M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 .9-1 1.7',
};

function RailBtn({ id, label, active, onClick }) {
  return (
    <button type="button"
      className={`swf-rail-btn${active ? ' active' : ''}`}
      onClick={onClick} aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d={I[id]} />
      </svg>
    </button>
  );
}

export default function SwarmForgeIconRail({
  onConfigure, onToggleHistory, onOpenRagAdmin, onOpenHelp,
}) {
  return (
    <nav className="swf-rail" aria-label="SwarmForge navigation">
      <div className="swf-rail-top">
        <RailBtn id="dashboard" label="Dashboard" active onClick={() => {}} />
        <RailBtn id="configure" label="Configure" onClick={onConfigure} />
        <RailBtn id="history"   label="History"   onClick={onToggleHistory} />
        <RailBtn id="rag"       label="RAG Docs"  onClick={onOpenRagAdmin} />
      </div>
      <div className="swf-rail-bottom">
        <RailBtn id="help" label="Help" onClick={onOpenHelp} />
      </div>
    </nav>
  );
}
