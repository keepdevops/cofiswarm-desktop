import React, { Suspense, lazy, useState } from 'react';
import ErrorBoundary from '../../components/ErrorBoundary';
import './PromptField.css';

// Loaded on first Preview, so react-markdown stays out of the main bundle.
const PromptPreview = lazy(() => import('./PromptPreview'));

/**
 * System prompt editor: Markdown source with a rendered preview.
 *
 * The prompt is plain text on the wire (system_prompt in /api/configure). Stock
 * prompts live as DATA/config/agents/<name>.md, so they are written in Markdown,
 * and the model reads the source exactly as typed. The preview only shows how
 * it reads; it never changes the text. The renderer is PromptPreview, loaded
 * lazily; a failed load shows an error in place of the preview.
 */
export default function PromptField({ id = 'cf-prompt', label = 'Role / Prompt', value, onChange }) {
  const [tab, setTab] = useState('write');
  const text = value ?? '';
  const tabId = (t) => `${id}-tab-${t}`;

  return (
    <div className="cf-field cf-prompt">
      <div className="cf-prompt__head">
        <label className="cf-field__label" htmlFor={id}>{label}</label>
        <div className="cf-prompt__tabs" role="tablist" aria-label={`${label} view`}>
          {['write', 'preview'].map((t) => (
            <button key={t} type="button" role="tab" id={tabId(t)}
              aria-selected={tab === t} aria-controls={`${id}-panel`}
              className={`cf-prompt__tab${tab === t ? ' cf-prompt__tab--active' : ''}`}
              onClick={() => setTab(t)}>
              {t === 'write' ? 'Write' : 'Preview'}
            </button>
          ))}
        </div>
      </div>

      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={tabId(tab)}>
        {tab === 'write' ? (
          <textarea id={id} className="cf-input cf-textarea cf-prompt__source" rows={6}
            spellCheck={false} value={text} onChange={onChange}
            placeholder="You are the … Markdown is supported." />
        ) : (
          <div className="cf-prompt__preview" data-testid="cf-prompt-preview">
            {text.trim()
              ? (
                <ErrorBoundary>
                  <Suspense fallback={<p className="cf-prompt__empty" role="status">Loading preview…</p>}>
                    <PromptPreview text={text} />
                  </Suspense>
                </ErrorBoundary>
              )
              : <p className="cf-prompt__empty">Nothing to preview yet.</p>}
          </div>
        )}
      </div>
      <p className="cf-field__hint">
        Markdown. The model receives this text exactly as written; Preview only shows how it reads.
      </p>
    </div>
  );
}
