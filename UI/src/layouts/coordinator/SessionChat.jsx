import React from 'react';
import WorkspaceMessages from './WorkspaceMessages';
import MemoryControl from './MemoryControl';
import ReopenedRunNotice from './ReopenedRunNotice';
import FloatingPanel from './FloatingPanel';

const TITLE = 'Conversation';

/**
 * The session conversation: transcript, composer, reopened-run notice and memory
 * options. Detached, it floats over the page in a movable, resizable window
 * (FloatingPanel) and a stub holds its place in the session column.
 */
export default function SessionChat({
  detached, onDock, messages, awaiting, liveText, onEdit, onOutcome, bodyRef, onScroll,
  draft, setDraft, onKey, onSend, onStop, notCarried, memoryPrefs, setMemoryPref, unsaved, rag,
}) {
  const chat = (
    <>
      <WorkspaceMessages messages={messages} awaiting={awaiting} liveText={liveText}
        onEdit={onEdit} onOutcome={onOutcome} bodyRef={bodyRef} onScroll={onScroll} />
      <div className="cf-composer">
        <input className="cf-input cf-composer__input" placeholder="Ask the coordinator team anything…"
          value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} />
        {awaiting && onStop ? (
          <button type="button" className="cf-send cf-send--stop" aria-label="Stop"
            title="Stop this run and keep what has arrived" onClick={onStop}>■</button>
        ) : (
          <button type="button" className="cf-send" aria-label="Send" disabled={!draft.trim() || awaiting}
            onClick={onSend}>➤</button>
        )}
      </div>
      <ReopenedRunNotice show={notCarried} recall={memoryPrefs.recall} />
      <MemoryControl prefs={memoryPrefs} setPref={setMemoryPref} unsaved={unsaved} rag={rag} />
    </>
  );
  if (!detached) return chat;
  return (
    <section className="cf-chat--detached" aria-label={`${TITLE} placeholder`}>
      <p className="cf-graph__legend">
        {TITLE} is detached.{' '}
        <button type="button" className="cf-graph-zoom__btn" onClick={onDock}>Dock</button>
      </p>
      <FloatingPanel title={TITLE} storageKey="cf-conversation-float" onDock={onDock}>
        {chat}
      </FloatingPanel>
    </section>
  );
}
