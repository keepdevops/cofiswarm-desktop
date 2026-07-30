export {
  MIN_CODE_CHARS,
  LANGUAGE_ALIASES,
  normalizeLanguage,
  detectLanguage,
} from './codeExtractorDetect';

export {
  parseFenceInfo,
  extractFilenameFromComments,
  extractAllCodeBlocks,
  hasExtractableCode,
  extractPartialFence,
  formatFencesOnlyMarkdown,
  parseMarkdownCodeBlock,
  extractCodeBlock,
} from './codeExtractorFence';

