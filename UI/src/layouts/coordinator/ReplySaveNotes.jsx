import React from 'react';
import { useRunNotSaved } from '../../hooks/runSave';
import { useEditSaveStatus } from './replyEditSaves';
import './ReplySaveNotes.css';

const RUN_TEXT = { failed: '⚠ Not saved to history', unknown: '⚠ This run may not be saved to history' };
const EDIT_TEXT = { failed: '⚠ Edit not saved', unknown: '⚠ Edit may not be saved' };

/** Says under a reply that its run, or the last edit of it, is not in history. */
export default function ReplySaveNotes({ run, runId }) {
  const runNote = RUN_TEXT[useRunNotSaved(run)];
  const editNote = EDIT_TEXT[useEditSaveStatus(runId)];
  return (
    <>
      {runNote && <span className="cf-save-note" role="alert">{runNote}</span>}
      {editNote && <span className="cf-save-note" role="alert">{editNote}</span>}
    </>
  );
}
