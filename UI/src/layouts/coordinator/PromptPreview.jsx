import React from 'react';
import ReactMarkdown from 'react-markdown';

/**
 * Rendered Markdown for PromptField's Preview tab. A separate module so
 * react-markdown loads only when someone opens Preview, not in the main bundle.
 * react-markdown escapes raw HTML (no rehype-raw), so a prompt cannot inject markup.
 */
export default function PromptPreview({ text }) {
  return <ReactMarkdown>{text}</ReactMarkdown>;
}
