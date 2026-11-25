import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ExternalChange } from '@uiw/react-codemirror';

const MAX_SENT = 100; // values a parent may still hand back as `code`

function writeText(view, text) {
  if (view.state.toText(text).eq(view.state.doc)) return;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    annotations: ExternalChange.of(true), // not reported as typed
  });
}

/**
 * The text of an editor whose parent hands it back as `code`. CodeMirror owns the text:
 * only a `code` the editor did not send itself is written into it. react-codemirror gets
 * a `value` that never changes, because its own sync can remember a value older than the
 * last keystroke and write it once typing pauses, which loses what was typed since.
 */
export function useEditorText(code, onChange) {
  const [value] = useState(code);
  const [draft, setDraft] = useState(code); // what the toolbar copies, opens and downloads
  const draftRef = useRef(code); // the same, never a render behind
  const viewRef = useRef(null);
  const codeRef = useRef(code);
  const sentRef = useRef([]); // values sent and not handed back yet, oldest first

  const onType = useCallback((text) => {
    draftRef.current = text;
    sentRef.current.push(text);
    if (sentRef.current.length > MAX_SENT) sentRef.current.shift();
    setDraft(text);
    if (onChange) onChange(text);
  }, [onChange]);

  const onCreateEditor = useCallback((view) => {
    viewRef.current = view;
    writeText(view, draftRef.current);
  }, []);

  useLayoutEffect(() => {
    if (code === codeRef.current) return;
    codeRef.current = code;
    const echoed = sentRef.current.lastIndexOf(code);
    if (echoed >= 0) {
      sentRef.current.splice(0, echoed + 1);
      return;
    }
    sentRef.current = [];
    draftRef.current = code;
    setDraft(code);
    if (viewRef.current) writeText(viewRef.current, code);
  }, [code]);

  return { value, draft, onType, onCreateEditor };
}
