export const LANGUAGE_ALIASES = {
  'c++': 'cpp', 'cc': 'cpp', 'h': 'cpp', 'hpp': 'cpp', 'ino': 'cpp',
  'py': 'python', 'python3': 'python',
  'js': 'javascript', 'node': 'javascript',
  'ts': 'javascript',
  'typescript': 'javascript',
  'cs': 'csharp',
  'golang': 'go',
  'rs': 'rust',
  'md': 'markdown',
  'yml': 'yaml',
  'rb': 'ruby',
  'sh': 'bash', 'shell': 'bash', 'zsh': 'bash',
};

export const normalizeLanguage = (lang) => {
  const lower = lang?.toLowerCase().trim() || 'text';
  return LANGUAGE_ALIASES[lower] || lower;
};
