// Backend-only license module (NOT shipped). Adds signing on top of the shipped
// verify-only helpers in bin/license.mjs so there is a single verify implementation.
// The private key used by signLicense lives only on the licensing-server.
import crypto from 'node:crypto';

export { verifyLicense, deviceFingerprint } from '../ccc_scripts/bin/license.mjs';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const REQUIRED = ['id', 'email', 'type', 'edition', 'issued', 'v'];

/** Sign a claims object into a license token. `privateKey` is a KeyObject or PEM. */
export function signLicense(claims, privateKey) {
  const full = { v: 1, expires: null, device_fp: null, seats: null, ...claims };
  for (const k of REQUIRED) {
    if (full[k] === undefined || full[k] === null) throw new Error(`license: missing claim '${k}'`);
  }
  if (full.type !== 'desktop' && full.type !== 'server') {
    throw new Error(`license: invalid type '${full.type}'`);
  }
  const payload = Buffer.from(JSON.stringify(full));
  const key = typeof privateKey === 'string' ? crypto.createPrivateKey(privateKey) : privateKey;
  const sig = crypto.sign(null, payload, key); // null algo = Ed25519
  return `${b64url(payload)}.${b64url(sig)}`;
}
