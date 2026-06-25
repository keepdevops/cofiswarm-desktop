import { unwrapAgentText } from './unwrapAgentText';

describe('unwrapAgentText', () => {
  it('returns plain prose untouched', () => {
    expect(unwrapAgentText('Here is the answer.')).toBe('Here is the answer.');
  });

  it('leaves markdown / code prose alone', () => {
    const md = '## Title\n\n```python\nprint(1)\n```';
    expect(unwrapAgentText(md)).toBe(md);
  });

  it('unwraps {"final": ...}', () => {
    expect(unwrapAgentText('{"final": "done", "reasoning": "x"}')).toBe('done');
  });

  it('unwraps {"response": ...} ahead of other fields', () => {
    expect(unwrapAgentText('{"answer": "a", "response": "r"}')).toBe('r');
  });

  it('unwraps a ```json fenced wrapper', () => {
    expect(unwrapAgentText('```json\n{"answer": "42"}\n```')).toBe('42');
  });

  it('keeps malformed/partial JSON as raw text', () => {
    expect(unwrapAgentText('{"final": "incomplete')).toBe('{"final": "incomplete');
  });

  it('keeps a JSON object with no known answer field', () => {
    const blob = '{"foo": "bar"}';
    expect(unwrapAgentText(blob)).toBe(blob);
  });

  it('ignores non-string input', () => {
    expect(unwrapAgentText(null)).toBe(null);
    expect(unwrapAgentText(undefined)).toBe(undefined);
  });
});
