import React, { useState } from 'react';
import FileTree from '../components/FileTree';
import CodeDisplay from '../components/CodeDisplay';

/**
 * "Files" tab — the session's real file workspace. The left column browses the
 * per-session sandbox (FileTree → :8002 sidecar); clicking a file loads it into
 * the CodeDisplay on the right, which can edit and "SAVE TO WS" back to disk via
 * the same sidecar. All of this is scoped to the active session id, so closing a
 * session and opening another swaps the whole workspace.
 */
export default function BrewFilesTab({ sessionId }) {
  // The file currently loaded into the editor: {path, content, language}.
  const [openFile, setOpenFile] = useState(null);

  return (
    <div className="brew-files-tab" style={{ display: 'flex', gap: '0.75rem', height: '100%', minHeight: 0 }}>
      <div
        className="brew-files-tree"
        style={{ width: '240px', flex: '0 0 240px', overflow: 'auto', borderRight: '1px solid #333', paddingRight: '0.5rem' }}
      >
        <FileTree sessionId={sessionId} onOpenFile={setOpenFile} />
      </div>

      <div className="brew-files-editor" style={{ flex: 1, minWidth: 0, overflow: 'auto' }}>
        {openFile ? (
          <CodeDisplay
            key={openFile.path}
            code={openFile.content}
            language={openFile.language}
            sessionId={sessionId}
            filePath={openFile.path}
            editorHeight="auto"
          />
        ) : (
          <div style={{ opacity: 0.7, padding: '1rem' }}>
            {sessionId
              ? 'Select a file from the workspace to open it here.'
              : 'No active session — start a run to create a workspace.'}
          </div>
        )}
      </div>
    </div>
  );
}
