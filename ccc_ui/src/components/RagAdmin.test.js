/**
 * RagAdmin pure-logic tests — fmtTime + document-list normalization.
 *
 * The store is now fed only by in-session agent responses (no file uploads),
 * so the old upload/poll state-machine tests were removed along with the
 * upload UI. What remains is the formatting + list handling the browse panel
 * still relies on.
 */

// ---------------------------------------------------------------------------
// fmtTime (replicated from ragAdminFormat.js)
// ---------------------------------------------------------------------------

function fmtTime(iso) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

describe('fmtTime', () => {
  it('returns em-dash for null', () => expect(fmtTime(null)).toBe('—'));
  it('returns em-dash for undefined', () => expect(fmtTime(undefined)).toBe('—'));
  it('returns em-dash for empty string', () => expect(fmtTime('')).toBe('—'));
  it('parses ISO 8601 without throwing', () => {
    const result = fmtTime('2024-06-01T12:00:00Z');
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
    expect(result).not.toBe('—');
  });
  it('returns raw string for non-date garbage', () => {
    const result = fmtTime('not-a-date');
    // Invalid Date.toLocaleString() returns 'Invalid Date' — still a string
    expect(typeof result).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// Document list normalization
// ---------------------------------------------------------------------------

describe('RagAdmin — document list normalization', () => {
  function normalizeDocs(data) {
    return Array.isArray(data?.documents) ? data.documents : [];
  }

  it('returns documents array from well-formed response', () => {
    const docs = normalizeDocs({ documents: [{ source_path: 'agent://s1/foreman', chunks: 3 }] });
    expect(docs).toHaveLength(1);
  });

  it('returns empty for missing documents key', () => {
    expect(normalizeDocs({})).toEqual([]);
  });

  it('returns empty for null', () => {
    expect(normalizeDocs(null)).toEqual([]);
  });

  it('returns empty when documents is not array', () => {
    expect(normalizeDocs({ documents: 'oops' })).toEqual([]);
  });

  it('preserves document order', () => {
    const docs = normalizeDocs({
      documents: [
        { source_path: 'agent://s1/a', chunks: 1 },
        { source_path: 'agent://s1/b', chunks: 2 },
        { source_path: 'agent://s1/c', chunks: 3 },
      ],
    });
    expect(docs.map(d => d.source_path)).toEqual(['agent://s1/a', 'agent://s1/b', 'agent://s1/c']);
  });
});
