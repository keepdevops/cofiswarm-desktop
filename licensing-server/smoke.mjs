// Offline smoke test of the signing/store core (no Stripe network).
//   STRIPE_SECRET_KEY=sk_test_dummy LICENSING_NO_LISTEN=1 node licensing-server/smoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueLicense, store } from './server.mjs';
import { verifyLicense } from '../ccc_scripts/bin/license.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = fs.readFileSync(path.join(here, '..', 'licensing', 'pubkey.pem'), 'utf8');

// desktop one-time license
const d = issueLicense({ type: 'desktop', email: 'buyer@example.com', session_id: 'cs_test_d' });
const dv = verifyLicense(d.token, pub);
assert.equal(dv.ok, true, 'desktop token verifies');
assert.equal(dv.claims.type, 'desktop');
assert.equal(dv.claims.expires, null, 'desktop is perpetual');
assert.equal(store.bySession('cs_test_d').id, d.id, 'lookup by session');

// server subscription license (30-day period)
const periodEnd = Math.floor((Date.now() + 30 * 86400000) / 1000);
const s = issueLicense({ type: 'server', email: 'org@example.com', session_id: 'cs_test_s', subscription: 'sub_1', periodEndSec: periodEnd });
const sv = verifyLicense(s.token, pub, { graceDays: 14 });
assert.equal(sv.ok, true, 'server token verifies');
assert.ok(sv.claims.expires, 'server has an expiry');
assert.equal(store.bySubscription('sub_1').id, s.id, 'lookup by subscription');

console.log('[smoke] OK — desktop perpetual + server subscription issued, signed, and verify against pubkey');
