#!/usr/bin/env node
// The oldest macOS the shipped binaries run on, said in plain words. Without
// this an older Mac gets a dyld "Symbol not found" crash from the coordinator.
// Keep MIN_MACOS equal to MATRIX_MACOS_MIN (yyyyy/macos_target.sh);
// verify-dist.sh fails a build where they differ.
// Run directly (install.sh does), it prints the message and exits 1.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MIN_MACOS = '14.0';

const parts = (v) => { const [major, minor = 0] = String(v).split('.').map(Number); return [major, minor]; };

// The message for a macOS `version` below the floor, else null.
export function upgradeMessage(version, min = MIN_MACOS) {
  const [major, minor] = parts(version);
  const [minMajor, minMinor] = parts(min);
  if (major > minMajor || (major === minMajor && minor >= minMinor)) return null;
  return `You need to upgrade to macOS ${min.replace(/\.0$/, '')} or newer to run Cofiswarm Desktop (this Mac has ${version}).`;
}

// null on other systems, and when the version cannot be read: that is logged,
// and the stack is not blocked on a guess.
export function macosUpgradeNeeded() {
  if (process.platform !== 'darwin') return null;
  const r = spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' });
  const version = r.status === 0 ? r.stdout.trim() : '';
  if (!/^\d+(\.\d+)*$/.test(version)) {
    console.error(`[cofiswarm-desktop] could not read the macOS version: ${r.error?.message || r.stderr || r.stdout}`);
    return null;
  }
  return upgradeMessage(version);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const message = macosUpgradeNeeded();
  if (message) { console.error(message); process.exit(1); }
}
