export function parseFenceInfo(info) {
  const trimmed = (info || '').trim();
  if (!trimmed) return { lang: '', filename: null };
  let lang = '';
  let filename = null;
  for (const part of trimmed.split(/\s+/)) {
    if (part.startsWith('filename=')) filename = part.slice(9).trim();
    else if (!lang) lang = part;
  }
  return { lang, filename };
}
