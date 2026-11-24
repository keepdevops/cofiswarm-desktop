// The launcher's first coordinator is its own child. Configure and Shutdown
// both kill that process by port (SIGKILL). Configure then starts a detached
// replacement; Shutdown retires the supervisor and starts nothing. A crash is
// any other death. With no replacement, only a crash should take the desktop
// process down — Shutdown leaves the proxy and the UI up.

export function coordinatorExitAction({ signal, replaced, proxyAlive }) {
  if (replaced) return 'continue';
  if (signal === 'SIGKILL' && proxyAlive) return 'stay';
  return 'shutdown';
}
