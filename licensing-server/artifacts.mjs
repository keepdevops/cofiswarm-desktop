// Data layer: the release tarballs /download serves. Read-only.
// Standalone: the directory is passed in by server.mjs.
import fs from 'node:fs';
import path from 'node:path';

// <os>-<arch>, e.g. darwin-arm64, linux-x64. Anything else (a "/" or "..") is
// refused, so a query string cannot name a file outside the directory.
const PLATFORM = /^[a-z0-9]+-[a-z0-9_]+$/;

export class Artifacts {
  constructor(dir) {
    if (!dir) throw new Error('Artifacts: a directory is required');
    this.dir = dir;
  }

  /** Path of the tarball for a platform, or null when it is not built (or the name is invalid). */
  find(platform) {
    if (typeof platform !== 'string' || !PLATFORM.test(platform)) {
      console.error(`[artifacts] refused platform name ${JSON.stringify(platform)}`);
      return null;
    }
    const file = path.join(this.dir, `cofiswarm-desktop-${platform}.tar.gz`);
    return fs.existsSync(file) ? file : null;
  }
}
