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
    // The returned path is built from the directory listing, never from the
    // request: the listing entry is compared with the wanted name, so the caller's
    // text cannot reach the filesystem as a path.
    const wanted = `cofiswarm-desktop-${platform}.tar.gz`;
    let entries;
    try {
      entries = fs.readdirSync(this.dir);
    } catch (err) {
      console.error(`[artifacts] cannot read ${this.dir}: ${err.message}`);
      return null;
    }
    const hit = entries.find((name) => name === wanted);
    return hit ? path.join(this.dir, hit) : null;
  }
}
