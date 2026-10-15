import { readStoredNumber, writeStoredNumber } from './resizableStorage';

test('a stored size round-trips, and graph height rounds', () => {
  writeStoredNumber('cf-col', 240.4, 'ResizableColumns');
  expect(localStorage.getItem('cf-col')).toBe('240.4');
  expect(readStoredNumber('cf-col', 10, 'ResizableColumns')).toBe(240);

  writeStoredNumber('cf-h', 400.6, 'ResizableGraph', { round: true });
  expect(localStorage.getItem('cf-h')).toBe('401');
});

test('a failed read returns the fallback and logs the caller', () => {
  const err = new Error('denied');
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw err; });
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(readStoredNumber('cf-col', 300, 'ResizableColumns')).toBe(300);
  expect(spy).toHaveBeenCalledWith('ResizableColumns: localStorage read failed:', err);
  spy.mockRestore();
  Storage.prototype.getItem.mockRestore();
});
