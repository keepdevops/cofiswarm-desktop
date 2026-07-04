import React, { useState } from 'react';
import { modelShortName } from './BrewAgentCard';
import BrewAgentPopout from './BrewAgentPopout';
import { buildMeta } from './BrewAgentGridRow';
import { extractCodeBlock, hasExtractableCode } from '../utils/codeExtractor';

function rowState(err, loading, response) {
  if (err) return { cls: 'err', label: 'Failed', text: err };
  if (loading && !response) return { cls: 'run', label: 'Running…', text: '' };
  if (response) return { cls: 'ok', label: 'Ready', text: response.replace(/\s+/g, ' ').trim() };
  return { cls: 'idle', label: 'Awaiting…', text: '' };
}

/** Compact list view of the live roster — one row per agent. */
export default function SwarmForgeAgentList({
  activeAgents, responses, agentErrors = {}, loading, timings = {},
  rolesByName = {}, onEditAgent,
  flatPickMode = false, pickedFlatAgent = null, onPickFlatAgent = null,
}) {
  const [popout, setPopout] = useState(null);

  return (
    <div className="swf-list">
      {activeAgents.map(agent => {
        const { name, model } = agent;
        const response = responses[name];
        const err = agentErrors[name];
        const st = rowState(err, loading, response);
        const ctx = rolesByName[name]?.context;
        const meta = buildMeta(agent, timings[name], err, loading, !!response, ctx);
        const { code, language } = response ? extractCodeBlock(response) : { code: null, language: null };
        const isPickable = flatPickMode && response && !loading;
        const canEdit = onEditAgent && rolesByName[name];

        const onRowClick = isPickable ? () => onPickFlatAgent(name)
          : canEdit ? () => onEditAgent(name) : undefined;

        return (
          <div key={name}
            className={`swf-row${pickedFlatAgent === name ? ' picked' : ''}${onRowClick ? ' clickable' : ''}`}
            role={onRowClick ? 'button' : undefined}
            tabIndex={onRowClick ? 0 : undefined}
            onClick={onRowClick}
            onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(); } : undefined}>
            <span className={`swf-row-dot swf-row-dot--${st.cls}`} />
            <span className="swf-row-name">{name.toUpperCase()}</span>
            <span className="swf-row-meta">{modelShortName(model)} · {meta}</span>
            {hasExtractableCode(response) && <span className="swf-row-badge">CODE</span>}
            <span className={`swf-row-state swf-row-state--${st.cls}`}>{st.label}</span>
            <span className="swf-row-preview">{st.text}</span>
            <span className="swf-row-actions">
              {response && (
                <button type="button" className="swf-row-btn" title="View response"
                  onClick={e => { e.stopPropagation();
                    setPopout({ name, model: modelShortName(model), meta, response,
                      error: null, code: code && code.trim().length >= 10 ? code : null, language }); }}>⤢</button>
              )}
              {canEdit && (
                <button type="button" className="swf-row-btn swf-row-btn--edit"
                  onClick={e => { e.stopPropagation(); onEditAgent(name); }}>Edit</button>
              )}
            </span>
          </div>
        );
      })}

      {popout && (
        <BrewAgentPopout
          name={popout.name} model={popout.model} meta={popout.meta}
          response={popout.response} error={popout.error}
          code={popout.code} language={popout.language}
          loading={loading && !!popout.response}
          onClose={() => setPopout(null)}
        />
      )}
    </div>
  );
}
