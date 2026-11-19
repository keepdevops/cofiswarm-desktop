// VERIFY-ONLY license helpers (no signing — the private key never ships).
// Not shipped: package.json `files` and stage-dist.sh both leave it out, and the
// runtime enforces no licence. It is the single verify implementation for the
// signing tooling: licensing/license.mjs, licensing/issue.mjs and
// licensing-server/smoke.mjs import it. The signing side lives in licensing/.
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const fromB64url = (s) => Buffer.from(s, 'base64url');
const REQUIRED = ['id', 'email', 'type', 'edition', 'issued', 'v'];

/** Verify a license token against the public key. Returns { ok, claims, reason }. */
export function verifyLicense(token, publicKey, { now = new Date(), graceDays = 0 } = {}) {
  try {
    if (typeof token !== 'string' || !token.includes('.')) return { ok: false, reason: 'malformed' };
    const [payloadB64, sigB64] = token.trim().split('.');
    const payload = fromB64url(payloadB64);
    const key = typeof publicKey === 'string' ? crypto.createPublicKey(publicKey) : publicKey;
    if (!crypto.verify(null, payload, key, fromB64url(sigB64))) return { ok: false, reason: 'bad-signature' };
    const claims = JSON.parse(payload.toString());
    for (const k of REQUIRED) {
      if (claims[k] === undefined || claims[k] === null) return { ok: false, reason: `missing-${k}`, claims };
    }
    if (claims.expires) {
      const cutoff = new Date(new Date(claims.expires).getTime() + graceDays * 86400000);
      if (now > cutoff) return { ok: false, reason: 'expired', claims };
    }
    return { ok: true, claims };
  } catch (err) {
    return { ok: false, reason: `error:${err.message}` };
  }
}

/** Stable per-machine fingerprint for desktop single-device binding. */
export function deviceFingerprint() {
  let machineId = '';
  try {
    if (process.platform === 'darwin') {
      const out = execSync('ioreg -rd1 -c IOPlatformExpertDevice', { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      machineId = (out.match(/IOPlatformUUID"\s*=\s*"([^"]+)"/) || [])[1] || '';
    } else if (process.platform === 'linux') {
      machineId = fs.readFileSync('/etc/machine-id', 'utf8').trim();
    }
  } catch (err) {
    // A container or minimal host may have neither; the hostname basis still works.
    console.warn(`[license] no machine id (${err.message}); using hostname only`);
  }
  const basis = `${machineId}|${os.hostname()}|${os.platform()}|${os.arch()}`;
  return crypto.createHash('sha256').update(basis).digest('base64url').slice(0, 32);
}
