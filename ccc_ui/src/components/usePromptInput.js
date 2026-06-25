import { useState, useEffect, useRef } from 'react';
import useRagHealth from '../hooks/useRagHealth';
import { useModeParams } from './ModeParamControls';
import { usePromptInputRag } from './usePromptInputRag';

/** State, effects, and submit handlers for PromptInput. */
export function usePromptInput({
  onSubmit,
  loading = false,
  disabled = false,
  externalPrompt,
  externalTemperature,
  onPromptConsumed,
  activeAgents = [],
  activeMode,
  useRag = false,
}) {
  const ragHealth = useRagHealth(true);
  const [prompt, setPrompt] = useState('');
  const { buildModeOpts, ...modeParamFields } = useModeParams();
  const [temperature, setTemperature] = useState(0.2);
  const {
    ragTopK, setRagTopK, ragMinScore, setRagMinScore,
    selectedRagAgents, setSelectedRagAgents, saveToRag, setSaveToRag,
  } = usePromptInputRag();

  const [showRagPicker, setShowRagPicker] = useState(false);
  // source_paths of RAG docs the user inserted, used to auto-scope retrieval.
  const [ragSources, setRagSources] = useState([]);

  const textareaRef = useRef(null);

  /** Append an @-reference to an indexed RAG document and scope retrieval to it. */
  const insertRagRef = (doc) => {
    const src = doc?.source_path;
    if (!src) return;
    const ref = `@${src}`;
    setPrompt((p) => (p ? `${p.replace(/\s*$/, '')} ${ref} ` : `${ref} `));
    setRagSources((prev) => (prev.includes(src) ? prev : [...prev, src]));
    setShowRagPicker(false);
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [prompt]);

  const onPromptConsumedRef = useRef(onPromptConsumed);
  useEffect(() => { onPromptConsumedRef.current = onPromptConsumed; }, [onPromptConsumed]);

  useEffect(() => {
    if (externalPrompt !== undefined && externalPrompt !== null) {
      setPrompt(externalPrompt);
      onPromptConsumedRef.current?.();
    }
  }, [externalPrompt]);

  useEffect(() => {
    if (externalTemperature !== undefined && externalTemperature !== null) {
      setTemperature(externalTemperature);
    }
  }, [externalTemperature]);

  const submitPrompt = (opts = {}) => {
    if (prompt.trim() && !loading && !disabled) {
      // Only scope to sources whose @reference is still present in the prompt,
      // so deleting the reference removes the scope (no stale filtering).
      const activeSources = ragSources.filter((s) => prompt.includes(s));
      const ragOpts = useRag
        ? {
          ragTopK, ragMinScore,
          ...(selectedRagAgents.length > 0 ? { ragAgents: selectedRagAgents } : {}),
          ...(activeSources.length > 0 ? { ragSources: activeSources } : {}),
        }
        : {};
      const modeOpts = buildModeOpts(activeMode, activeAgents);
      // saveToRag is independent of useRag: a user can withhold a session's
      // results from RAG whether or not they retrieved context for it.
      onSubmit(prompt.trim(), temperature, { saveToRag, ...ragOpts, ...modeOpts, ...opts });
    }
  };

  const handleSubmit = (e) => { e.preventDefault(); submitPrompt(); };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitPrompt(); }
  };

  return {
    ragHealth, prompt, setPrompt, temperature, setTemperature,
    ragTopK, setRagTopK, ragMinScore, setRagMinScore,
    selectedRagAgents, setSelectedRagAgents, saveToRag, setSaveToRag,
    textareaRef, modeParamFields, handleSubmit, handleKeyDown, submitPrompt,
    showRagPicker, setShowRagPicker, insertRagRef,
  };
}
