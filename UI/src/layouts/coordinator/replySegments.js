// A coordinator reply as the parts its editors show, and the reply text after one part
// is edited. Every byte of the reply belongs to exactly one part, so an edit changes
// the bytes of its own part and nothing else.

// A whole line of **name**: how a multi-agent reply labels each agent's part.
export const AGENT_HEADING = /^\*\*([^*\n]+)\*\*[ \t]*$/gm;

const FENCE = '```';
const toLf = (text) => text.replace(/\r\n?/g, '\n'); // the line endings CodeMirror gives
// Not a lone \r: the info line of a fence ends at a \n.
const firstEol = (text) => /\r?\n/.exec(text)?.[0];

function codeSegment(raw, replyEol) {
  const nl = raw.indexOf('\n');
  const open = raw.slice(0, nl + 1); // the info line, '' for a block on its fence's line
  const rest = raw.slice(nl + 1);
  const core = rest.replace(/\s+$/, '');
  return {
    kind: 'code', raw, open, core, tail: rest.slice(core.length),
    code: core, info: open.trim(),
    eol: firstEol(rest) ?? firstEol(open) ?? replyEol,
  };
}

// Where a trailing run of CR/LF starts. A scan from the end, not a /(?:\r\n?|\n)*$/
// match, which retries from every position and is quadratic on a long run of newlines.
function trailingEolStart(text) {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end -= 1;
  return end;
}

function noteSegment(raw, replyEol) {
  const open = /^(?:\r\n?|\n)*/.exec(raw)[0];
  const rest = raw.slice(open.length);
  const core = rest.slice(0, trailingEolStart(rest));
  return {
    kind: 'note', raw, open, core, tail: rest.slice(core.length),
    code: raw.replace(/^\n+|\n+$/g, ''),
    eol: firstEol(raw) ?? replyEol,
  };
}

// A well-formed reply has an odd number of ``` segments. An even count is an
// unterminated fence: the section is prose, so a half-open block is not an editor.
function section(name, lead, text, replyEol) {
  const pieces = text.split(FENCE);
  if (pieces.length === 1 || pieces.length % 2 === 0) return { name, lead, text, segments: null };
  return {
    name,
    lead, // the heading's own bytes, '' without one
    text,
    segments: pieces.map((raw, i) => (i % 2 ? codeSegment(raw, replyEol) : noteSegment(raw, replyEol))),
    hasComment: pieces.some((raw, i) => i % 2 === 0 && raw.trim()),
  };
}

function splitSections(raw, replyEol) {
  const headings = [...raw.matchAll(AGENT_HEADING)];
  const out = [];
  const first = headings.length ? headings[0].index : raw.length;
  if (first > 0 || headings.length === 0) out.push(section(null, '', raw.slice(0, first), replyEol));
  headings.forEach((heading, i) => {
    let from = heading.index + heading[0].length;
    if (out.length && raw[from] === '\n') from += 1; // not in the first section: it shows its newline
    const to = headings[i + 1]?.index ?? raw.length;
    out.push(section(heading[1], raw.slice(heading.index, from), raw.slice(from, to), replyEol));
  });
  return out;
}

export function parseReply(raw) {
  return { raw, sections: splitSections(raw, firstEol(raw) ?? '\n') };
}

/** What a segment's editor shows: what it last sent, else the reply's text, trimmed. */
export const shownCode = (segment) => segment.shown ?? segment.code;

/** `value` (LF) with the line endings of `core` wherever the two have the same text. */
function restoreEol(core, value, eol) {
  if (eol === '\n' && !core.includes('\r')) return value;
  const units = core.match(/\r\n|[^]/g) ?? [];
  const old = toLf(core);
  let head = 0;
  while (head < old.length && head < value.length && old[head] === value[head]) head += 1;
  let end = 0;
  const limit = Math.min(old.length, value.length) - head;
  while (end < limit && old[old.length - 1 - end] === value[value.length - 1 - end]) end += 1;
  const withEol = (text) => text.replace(/\n/g, eol);
  const result = units.slice(0, head).join('')
    + withEol(value.slice(head, value.length - end))
    + units.slice(units.length - end).join('');
  // A lone \r left beside a \n would read as one line ending.
  return toLf(result) === value ? result : withEol(value);
}

// Always from the segment as it was parsed, never from an earlier edit of it, so the
// result depends only on `value`. Blank ends of `value` are dropped; the reply's are kept.
function writeSegment({ kind, open, core, tail, eol }, value) {
  const lf = toLf(value);
  const typed = kind === 'code' ? lf.replace(/\s+$/, '') : lf.replace(/^\n+|\n+$/g, '');
  const text = typed === toLf(core) ? core : restoreEol(core, typed, eol);
  if (text === core) return open + core + tail;
  // A note that was only line endings: what follows it needs its own line.
  if (kind === 'note' && !core) return open + text + eol;
  if (kind === 'code') {
    // Two lines of code need lines of their own, or the first reads as the info string.
    if (!open && typed.includes('\n')) return eol + text + eol + tail;
    // A block that was empty may have no newline for its closing fence.
    if (open && !core && !tail.includes('\n')) return open + text + eol + tail;
  }
  return open + text + tail;
}

/** The reply after an editor sent `value`; `doc` itself when no byte changes. */
export function editReply(doc, sectionIndex, segmentIndex, value) {
  const target = doc.sections[sectionIndex];
  const segment = target.segments[segmentIndex];
  const raw = writeSegment(segment, value);
  if (raw === segment.raw) return doc;
  const segments = target.segments.slice();
  segments[segmentIndex] = { ...segment, raw, shown: value };
  const sections = doc.sections.slice();
  sections[sectionIndex] = { ...target, segments, text: segments.map((s) => s.raw).join(FENCE) };
  return { raw: sections.map((s) => s.lead + s.text).join(''), sections };
}
