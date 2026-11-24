/**
 * Stream callbacks that go quiet once their run has been left (stopped, or
 * superseded by another prompt). Aborting the request does not recall events
 * already read, and they must not land on whatever is shown next. The stream
 * layer has logged any error before it gets here.
 */
export function createRunGuard() {
  let live = true;
  return {
    end() { live = false; },
    guard(callbacks) {
      return Object.fromEntries(Object.entries(callbacks).map(([name, fn]) => (
        [name, (...args) => (live ? fn(...args) : undefined)]
      )));
    },
  };
}
