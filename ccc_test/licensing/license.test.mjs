// Run: node --test ccc_test/licensing/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { signLicense, verifyLicense, deviceFingerprint } from '../../licensing/license.mjs';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const base = {
  id: 'lic_1', email: 'a@b.com', type: 'desktop', edition: 'pro',
  issued: new Date().toISOString(), device_fp: 'fp123',
};

test('valid token verifies and round-trips claims', () => {
  const r = verifyLicense(signLicense(base, privateKey), publicKey);
  assert.equal(r.ok, true);
  assert.equal(r.claims.id, 'lic_1');
  assert.equal(r.claims.type, 'desktop');
});

test('tampered payload fails signature', () => {
  const [p, s] = signLicense(base, privateKey).split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  claims.type = 'server'; // try to upgrade desktop → server
  const forged = `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`;
  assert.equal(verifyLicense(forged, publicKey).ok, false);
});

test('wrong public key fails', () => {
  const other = crypto.generateKeyPairSync('ed25519').publicKey;
  assert.equal(verifyLicense(signLicense(base, privateKey), other).reason, 'bad-signature');
});

test('expired server license fails past grace, passes within grace', () => {
  const mk = (daysAgo) => signLicense(
    { ...base, type: 'server', seats: 1, device_fp: null, expires: new Date(Date.now() - daysAgo * 86400000).toISOString() },
    privateKey);
  assert.equal(verifyLicense(mk(5), publicKey, { graceDays: 3 }).reason, 'expired');
  assert.equal(verifyLicense(mk(1), publicKey, { graceDays: 3 }).ok, true);
});

test('perpetual desktop (expires:null) never expires', () => {
  assert.equal(verifyLicense(signLicense({ ...base, expires: null }, privateKey), publicKey).ok, true);
});

test('malformed token reported, not thrown', () => {
  assert.equal(verifyLicense('garbage', publicKey).reason, 'malformed');
});

test('signLicense rejects missing/invalid claims', () => {
  assert.throws(() => signLicense({ ...base, id: undefined }, privateKey), /missing claim/);
  assert.throws(() => signLicense({ ...base, type: 'cloud' }, privateKey), /invalid type/);
});

test('deviceFingerprint is stable and non-trivial', () => {
  const a = deviceFingerprint();
  assert.ok(a.length >= 16);
  assert.equal(a, deviceFingerprint());
});
