/**
 * Code-fence helpers the Workspace uses to render agent replies
 * (CoordinatorBody): normalizeLanguage (fence language aliases) and
 * parseFenceInfo (`lang filename=...`). The rest of the old codeExtractor
 * module was never called by the app and was removed with its tests.
 */
import { normalizeLanguage } from './codeExtractorDetect';
import { parseFenceInfo } from './codeExtractorFence.parse';


// ---------------------------------------------------------------------------
// normalizeLanguage
// ---------------------------------------------------------------------------

test.each([
  ['ts',         'javascript'],
  ['typescript', 'javascript'],
  ['js',         'javascript'],
  ['node',       'javascript'],
  ['py',         'python'],
  ['python3',    'python'],
  ['sh',         'bash'],
  ['zsh',        'bash'],
  ['c++',        'cpp'],
  ['cc',         'cpp'],
  ['hpp',        'cpp'],
  ['yml',        'yaml'],
  ['rb',         'ruby'],
  ['rs',         'rust'],
  ['md',         'markdown'],
  ['golang',     'go'],
])('normalizeLanguage: %s → %s', (input, expected) => {
  expect(normalizeLanguage(input)).toBe(expected);
});

test('normalizeLanguage: already-canonical key passes through', () => {
  expect(normalizeLanguage('python')).toBe('python');
  expect(normalizeLanguage('javascript')).toBe('javascript');
  expect(normalizeLanguage('go')).toBe('go');
});

test('normalizeLanguage: unknown string passes through lowercased', () => {
  expect(normalizeLanguage('COBOL')).toBe('cobol');
  expect(normalizeLanguage('elixir')).toBe('elixir');
});

test('normalizeLanguage: null → text', () => {
  expect(normalizeLanguage(null)).toBe('text');
});

test('normalizeLanguage: undefined → text', () => {
  expect(normalizeLanguage(undefined)).toBe('text');
});

test('normalizeLanguage: empty string → text', () => {
  expect(normalizeLanguage('')).toBe('text');
});

// ---------------------------------------------------------------------------
// parseFenceInfo
// ---------------------------------------------------------------------------

test('parseFenceInfo: language and filename=', () => {
  expect(parseFenceInfo('python filename=src/a.py')).toEqual({
    lang: 'python',
    filename: 'src/a.py',
  });
});
