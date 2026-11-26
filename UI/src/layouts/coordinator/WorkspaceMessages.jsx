import React from 'react';
import CoordinatorBody from './CoordinatorBody';
import ReplyOutcome from './ReplyOutcome';
import ReplySaveNotes from './ReplySaveNotes';
import UserPromptBody from './UserPromptBody';

/** The session transcript, plus the reply still streaming in. */
export default function WorkspaceMessages({ messages, awaiting, liveText, onEdit, onOutcome, lessons, bodyRef, onScroll }) {
  return (
    <div className="cf-session__body" ref={bodyRef} onScroll={onScroll}>
      {messages.map((m) => (
        <div key={m.id} className={`cf-msg cf-msg--${m.from}`}>
          {m.from === 'coordinator' && <span className="cf-msg__avatar">☕</span>}
          <div className="cf-msg__col">
            {m.from === 'coordinator' && <span className="cf-msg__who">Coordinator Team</span>}
            <div className="cf-msg__bubble">
              {m.from === 'coordinator' ? <CoordinatorBody text={m.text} messageId={m.id} onEdit={onEdit} />
                : <UserPromptBody text={m.text} />}
            </div>
            {m.from === 'coordinator' && <ReplySaveNotes run={m.saveRun} runId={m.runId} />}
            {m.from === 'coordinator' && <ReplyOutcome runId={m.runId} verdict={m.outcome} lessons={lessons} onChange={onOutcome} />}
          </div>
        </div>
      ))}
      {awaiting && (
        <div className="cf-msg cf-msg--coordinator">
          <span className="cf-msg__avatar">☕</span>
          <div className="cf-msg__col">
            <span className="cf-msg__who">Coordinator Team</span>
            <div className="cf-msg__bubble">
              {liveText
                ? <CoordinatorBody text={liveText} />
                : <span className="cf-typing">● ● ●</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
