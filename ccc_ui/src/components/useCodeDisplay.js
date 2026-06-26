import { useState, useRef, useEffect } from 'react';
import { normalizeLanguage } from '../utils/codeExtractor';
import { writeFile } from '../api/filesApi';

export function useCodeDisplay({ initialCode, code: controlledCode, language: rawLanguage, isStreaming, autoScroll, onAutoScrollChange, sessionId, filePath }) {
  const [isEditable, setIsEditable] = useState(false);
  const [editedCode, setEditedCode] = useState(controlledCode ?? initialCode ?? '');
  const [copyFeedback, setCopyFeedback] = useState('COPY');
  const [saveFeedback, setSaveFeedback] = useState('SAVE TO WS');
  const fileInputRef = useRef(null);
  const copyTimerRef = useRef(null);
  const saveTimerRef = useRef(null);
  const editorWrapRef = useRef(null);

  const language = normalizeLanguage(rawLanguage);
  const incoming = controlledCode !== undefined ? controlledCode : initialCode;

  useEffect(() => {
    if (isEditable) return;
    setEditedCode(incoming ?? '');
  }, [incoming, isEditable]);

  useEffect(() => {
    if (isStreaming) setIsEditable(false);
  }, [isStreaming]);

  useEffect(() => {
    if (!isStreaming || !autoScroll) return;
    const scroller = editorWrapRef.current?.querySelector('.cm-scroller');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [editedCode, isStreaming, autoScroll]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(editedCode);
      setCopyFeedback('COPIED!');
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopyFeedback('COPY'), 2000);
    } catch (err) {
      console.error('[CodeDisplay] clipboard write failed:', err);
      setCopyFeedback('FAILED');
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopyFeedback('COPY'), 2000);
    }
  };

  const handleSave = () => {
    const extensionMap = { python: 'py', javascript: 'js', cpp: 'cpp', rust: 'rs', json: 'json' };
    const ext = extensionMap[language] || 'txt';
    const blob = new Blob([editedCode], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `swarm_export_${Date.now()}.${ext}`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // Server-backed save into the active session's workspace (the :8002 sidecar).
  // Distinct from handleSave above, which downloads a local copy via the browser.
  // Reuses `filePath` when the content came from the FileTree; otherwise prompts
  // for a workspace-relative path. All failures are surfaced, never silent.
  const handleSaveToWorkspace = async () => {
    if (!sessionId) return;
    const extMap = { python: 'py', javascript: 'js', cpp: 'cpp', rust: 'rs', json: 'json' };
    const suggested = filePath || `untitled.${extMap[language] || 'txt'}`;
    // eslint-disable-next-line no-alert
    const target = window.prompt('Save to workspace path:', suggested);
    if (!target) return;
    setSaveFeedback('SAVING…');
    try {
      await writeFile({ sessionId, path: target, content: editedCode });
      setSaveFeedback('SAVED!');
    } catch (err) {
      console.error('[CodeDisplay] workspace save failed:', err);
      setSaveFeedback('FAILED');
    } finally {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveFeedback('SAVE TO WS'), 2000);
    }
  };

  const handleFileOpen = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      setEditedCode(event.target.result);
      setIsEditable(true);
    };
    reader.onerror = () => {
      console.error('[CodeDisplay] FileReader failed to read:', file.name);
    };
    reader.readAsText(file);
  };

  const toggleAutoScroll = () => onAutoScrollChange?.(!autoScroll);

  return {
    language, isEditable, setIsEditable, editedCode, setEditedCode,
    copyFeedback, saveFeedback, fileInputRef, editorWrapRef,
    handleCopy, handleSave, handleSaveToWorkspace, handleFileOpen, toggleAutoScroll,
  };
}
