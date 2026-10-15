# PQ Licensing — Phase 1 (coficube-licensing core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create the standalone `coficube-licensing` repo with the licence format spec, a reference verifier,
hybrid Ed25519 + ML-DSA-65 signing, key generation, shared test vectors, SQLite records and a
provider-agnostic issuer; then move the old licensing code out of cofiswarmdev.

**Architecture:** Plain Node ES modules with no framework. `src/` contains small single-purpose modules
(format → payload → keys → sign/verify → status → records → issuer). `spec/` contains the normative
format document and committed test vectors, the only artefacts that the Desktop (Node) and Server (Go)
verifiers will copy later. The old Ed25519 code is kept under `legacy/` until Phase 3 replaces it.

**Tech Stack:** Node 26 (built-in `node:crypto` ML-DSA/Ed25519 and `node:sqlite`), `node:test`, Zod 4.

**Spec:** `docs/superpowers/specs/2026-10-02-pq-licensing-design.md` (in cofiswarmdev). Read §2, §4, §7, §9, §10.

## Global Constraints

- New repo path: `~/coficube-licensing` (sibling of `~/cofiswarmdev`), default branch `main`. Do **not** create a GitHub remote; the owner decides that.
- Runtime: `"engines": { "node": ">=26" }`. Only runtime dependency: `zod` (`^4.0.0`). Legacy server keeps its own `express`/`stripe`.
- Format string: `cofiswarm-license/1`. Signed message: `"cofiswarm-license/1\n" + payload` (UTF-8). Signature encoding: base64url, no padding.
- Required algorithms, both must verify: `Ed25519` and `ML-DSA-65`. Max file size **16384 bytes**.
- `kid` pattern: `^(desktop|server|test)-\d{4}-\d{2}[a-z]?$`. Test kids (`test-*`) are never accepted by product builds.
- Defaults: `grace_days` 14, `on_expiry` `"warn"`; an unknown `on_expiry` → effective `"warn"` + logged.
- States: `valid`, `expiring` (≤ 30 days to end), `grace`, `expired`, `invalid`. Reasons: `invalid:format`, `invalid:signature`, `invalid:payload`, `invalid:product`, `invalid:device`.
- Every file ≤ 300 LOC. Every `catch` logs explicitly (via an injected `log`, defaulting to `console`). No empty catch blocks. Zod at every external boundary.
- ML-DSA signatures are **randomised**: never compare signature bytes in tests; vectors are generated once and committed.

## Review Focus

1. **Non-ASCII licensee names** (e.g. `Zoë Ångström — 東京`): must sign and verify identically, since signatures cover UTF-8 bytes → vector `valid-unicode` (Task 6).
2. **Expiry day boundary:** a licence with `expires: 2027-01-31` is good for all of 31 Jan **UTC** and in grace from 1 Feb 00:00 UTC, whatever the local timezone → boundary tests (Task 5).
3. **Running `keygen` twice for the same kid** must never overwrite a private key → refusal test (Task 3).
4. **Two processes writing the records DB at once** (webhook + CLI later) must not fail with "database is locked" → `busy_timeout` + two-connection test (Task 7).
5. **Signing with the wrong product's key** (a `desktop-*` key for a `server` licence) must be refused by the issuer → guard test (Task 8).

---

## File structure (new repo `~/coficube-licensing`)

| Path | Responsibility |
|---|---|
| `package.json`, `.gitignore`, `README.md` | repo metadata; ignore `node_modules/`, `keys/`, `data/`, `.env`, `legacy/**/keys/`, `legacy/**/data/` |
| `spec/license-format.md` | **normative** format + verification rules (copied by product verifiers) |
| `spec/vectors/*.cflic`, `expected.json`, `test-public-keys.json` | committed test vectors |
| `src/format.mjs` | constants, base64url, signed message, envelope parse/serialise |
| `src/payload.mjs` | Zod payload schema v1, defaults, `parsePayload` |
| `src/keys.mjs` | key generation, write/load private keys, JWK public bundles |
| `src/sign.mjs` | produce a `.cflic` text from a payload |
| `src/status.mjs` | expiry state + effective policy |
| `src/verify.mjs` | reference verifier (spec §4.2) |
| `src/records.mjs` | SQLite records: licences, events, audit |
| `src/issuer.mjs` | `issue` / `renew` / `end` |
| `bin/keygen.mjs` | `keygen --kid … --out …` |
| `bin/make-vectors.mjs` | regenerates `spec/vectors/` |
| `test/*.test.mjs` | `node --test 'test/*.test.mjs'` |
| `legacy/licensing/`, `legacy/licensing-server/` | old Ed25519 code, moved unchanged except imports (Phase 3 replaces) |

---

### Task 1: Repo scaffold, normative format spec, and `format.mjs`

**Files:**
- Create: `~/coficube-licensing/package.json`, `.gitignore`, `README.md`, `spec/license-format.md`, `src/format.mjs`, `test/format.test.mjs`
- Modify (cofiswarmdev): `docs/superpowers/specs/2026-10-02-pq-licensing-design.md` §4.1 (pin date semantics; see Step 7)

**Interfaces:**
- Produces: `FORMAT`, `MAX_FILE_BYTES`, `REQUIRED_ALGS`, `b64url.encode(buf) → string`, `b64url.decode(str) → Buffer`,
  `signedMessage(payloadStr) → Buffer`, `parseEnvelope(text, { log = console } = {}) → { payload: string, signatures: Array<{alg,kid,sig}> }` (throws `LicenseFormatError` with `.reason = 'invalid:format'`),
  `serializeEnvelope(payloadStr, signatures) → string`, class `LicenseFormatError`.

- [ ] **Step 1: Create the repo and metadata**

```bash
mkdir -p ~/coficube-licensing/{src,bin,test,spec/vectors} && cd ~/coficube-licensing && git init -b main
```

`package.json`:
```json
{
  "name": "coficube-licensing",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "description": "Licence issuing for Cofiswarm Desktop and Cofiswarm Server: hybrid Ed25519 + ML-DSA-65 offline licence files.",
  "engines": { "node": ">=26" },
  "scripts": {
    "test": "node --test 'test/*.test.mjs'",
    "keygen": "node bin/keygen.mjs",
    "vectors": "node bin/make-vectors.mjs"
  },
  "dependencies": { "zod": "^4.0.0" }
}
```

`.gitignore`:
```
node_modules/
keys/
data/
.env
legacy/**/keys/
legacy/**/data/
legacy/**/node_modules/
```

`README.md`:
```markdown
# coficube-licensing

Issues offline licence files (`.cflic`) for **Cofiswarm Desktop** and **Cofiswarm Server**.
Hybrid signatures (Ed25519 + ML-DSA-65, both must verify). Private, internal: never ship this repo or `keys/`.

- Format (normative): [spec/license-format.md](spec/license-format.md)
- Test vectors shared with product verifiers: `spec/vectors/` (copy, never import)
- Tests: `npm test` (Node ≥ 26)
- Keys: `npm run keygen -- --kid desktop-2026-10 --out keys/`
- `legacy/`: the pre-PQ Ed25519 licensing + Stripe server, kept until Phase 3 replaces it.

Design: cofiswarmdev `docs/superpowers/specs/2026-10-02-pq-licensing-design.md`.
```

Run: `npm install` → Expected: `added 1 package`.

- [ ] **Step 2: Write `spec/license-format.md`** (normative; this text is what Desktop and Go copy)

```markdown
# Cofiswarm licence format — `cofiswarm-license/1` (normative)

## File
UTF-8 JSON, at most **16384 bytes**, extension `.cflic`:
`{ "format": "cofiswarm-license/1", "payload": "<JSON text>", "signatures": [ {"alg","kid","sig"}, … ] }`

- `payload` is a JSON **string**; signatures cover its exact UTF-8 bytes.
- Signed message = UTF-8 bytes of `"cofiswarm-license/1\n" + payload`.
- `sig` is base64url without padding (`^[A-Za-z0-9_-]+$`). Ed25519 = 64 bytes; ML-DSA-65 (FIPS 204) = 3309 bytes.
- Exactly **one** entry each for `Ed25519` and `ML-DSA-65`. Entries with any other `alg` are ignored.
- Public keys are distributed as a JWK bundle `{ "kid", "keys": [ {kty:"OKP",crv:"Ed25519",x,alg:"Ed25519",use:"sig",kid}, {kty:"AKP",alg:"ML-DSA-65",pub,use:"sig",kid} ] }`.

## Payload v1
| Field | Rule |
|---|---|
| `v` | `1` |
| `id` | `^lic_[0-9a-f-]{36}$` |
| `product` | `"desktop"` or `"server"` |
| `edition` | string, 1–200 chars |
| `licensee` | desktop: `{name, email}`; server: `{org, email}`; strings 1–200 chars; email matches `^[^@\s]+@[^@\s]+$` |
| `issued` | UTC timestamp `YYYY-MM-DDTHH:MM:SSZ` (no fractional seconds) |
| `expires` | calendar date `YYYY-MM-DD` or `null`/absent (= perpetual) |
| `grace_days` | integer 0–365, default 14 |
| `on_expiry` | string 1–32 chars, default `"warn"`; known values `warn`, `degrade`, `stop` |
| `limits` | object, optional positive integers `seats`, `nodes`; default `{}` |
| `features` | array (≤ 64) of strings 1–64 chars; default `[]` |
| `device_fp` | string 1–128 chars or `null`, default `null` |
Unknown payload fields are ignored.

## Verification (in order; first failure wins)
1. Size ≤ 16384 bytes, valid JSON object, `format` equal to `cofiswarm-license/1`, `payload` a string,
   `signatures` an array of `{alg,kid,sig}` strings with base64url `sig`, no duplicate `Ed25519`/`ML-DSA-65` entry → else `invalid:format`.
2. For `Ed25519` then `ML-DSA-65`: entry present, `kid` in the product's key set, signature valid → else `invalid:signature`.
3. `payload` parses as JSON and satisfies Payload v1 → else `invalid:payload`.
   `product` ≠ the checking product → `invalid:product`. `device_fp` non-null and ≠ local fingerprint → `invalid:device`.
4. State. `end` = start of the day **after** `expires`, 00:00:00 UTC (a licence is good for all of its `expires` day, UTC).
   `expires` null → `valid`. `now < end − 30 days` → `valid`; `now < end` → `expiring`;
   `now < end + grace_days` → `grace`; otherwise `expired`.
5. Effective policy = `on_expiry` if it is `warn`/`degrade`/`stop`, else `warn` (and the fallback is logged).
   The policy acts only when the state is `expired`.

Result object: `{ state, reason?, detail?, claims?, policy?, policyFallback? }`; `reason` only for `invalid`.
`detail` is free text for logs and is never compared by tests.
```

- [ ] **Step 3: Write the failing test** `test/format.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FORMAT, MAX_FILE_BYTES, REQUIRED_ALGS, b64url, signedMessage, parseEnvelope, serializeEnvelope, LicenseFormatError,
} from '../src/format.mjs';

const sigs = [{ alg: 'Ed25519', kid: 'test-2026-10', sig: 'AAAA' }, { alg: 'ML-DSA-65', kid: 'test-2026-10', sig: 'BBBB' }];
const quiet = { error() {}, warn() {} };

test('constants match the spec', () => {
  assert.equal(FORMAT, 'cofiswarm-license/1');
  assert.equal(MAX_FILE_BYTES, 16384);
  assert.deepEqual(REQUIRED_ALGS, ['Ed25519', 'ML-DSA-65']);
});

test('signedMessage prefixes the format and a newline, UTF-8', () => {
  assert.equal(signedMessage('{"a":"é"}').toString('utf8'), 'cofiswarm-license/1\n{"a":"é"}');
});

test('b64url round-trips without padding', () => {
  const s = b64url.encode(Buffer.from([0xfb, 0xff]));
  assert.equal(s, '-_8');
  assert.deepEqual([...b64url.decode(s)], [0xfb, 0xff]);
});

test('serialize then parse round-trips', () => {
  const env = parseEnvelope(serializeEnvelope('{"v":1}', sigs), { log: quiet });
  assert.equal(env.payload, '{"v":1}');
  assert.equal(env.signatures.length, 2);
});

for (const [name, text] of [
  ['not JSON', '{nope'],
  ['array', '[]'],
  ['wrong format', JSON.stringify({ format: 'cofiswarm-license/2', payload: '{}', signatures: sigs })],
  ['payload not string', JSON.stringify({ format: FORMAT, payload: {}, signatures: sigs })],
  ['signatures not array', JSON.stringify({ format: FORMAT, payload: '{}', signatures: {} })],
  ['sig not base64url', JSON.stringify({ format: FORMAT, payload: '{}', signatures: [{ alg: 'Ed25519', kid: 'k', sig: 'a+b/' }] })],
  ['duplicate Ed25519', JSON.stringify({ format: FORMAT, payload: '{}', signatures: [...sigs, sigs[0]] })],
  ['oversize', JSON.stringify({ format: FORMAT, payload: 'x'.repeat(MAX_FILE_BYTES), signatures: sigs })],
]) {
  test(`parseEnvelope rejects ${name} as invalid:format`, () => {
    assert.throws(() => parseEnvelope(text, { log: quiet }), (err) => err instanceof LicenseFormatError && err.reason === 'invalid:format');
  });
}

test('unknown algorithm entries are kept but not required', () => {
  const env = parseEnvelope(serializeEnvelope('{}', [...sigs, { alg: 'SLH-DSA-SHA2-128s', kid: 'k', sig: 'AAAA' }]), { log: quiet });
  assert.equal(env.signatures.length, 3);
});
```

- [ ] **Step 4: Run it to make sure it fails**

Run: `cd ~/coficube-licensing && node --test test/format.test.mjs`
Expected: FAIL, `Cannot find module '…/src/format.mjs'`.

- [ ] **Step 5: Implement `src/format.mjs`**

```js
// Licence envelope: constants, encoding and structural parsing (spec/license-format.md, step 1).
export const FORMAT = 'cofiswarm-license/1';
export const MAX_FILE_BYTES = 16384;
export const REQUIRED_ALGS = ['Ed25519', 'ML-DSA-65'];
const B64URL = /^[A-Za-z0-9_-]+$/;

export class LicenseFormatError extends Error {
  constructor(detail) {
    super(detail);
    this.name = 'LicenseFormatError';
    this.reason = 'invalid:format';
  }
}

export const b64url = {
  encode: (buf) => Buffer.from(buf).toString('base64url'),
  decode: (str) => Buffer.from(str, 'base64url'),
};

export function signedMessage(payload) {
  return Buffer.from(`${FORMAT}\n${payload}`, 'utf8');
}

export function serializeEnvelope(payload, signatures) {
  return `${JSON.stringify({ format: FORMAT, payload, signatures }, null, 2)}\n`;
}

/** Structural check only; signatures and payload are checked by verify.mjs. Throws LicenseFormatError. */
export function parseEnvelope(text, { log = console } = {}) {
  if (typeof text !== 'string') throw new LicenseFormatError('licence file is not text');
  const size = Buffer.byteLength(text, 'utf8');
  if (size > MAX_FILE_BYTES) throw new LicenseFormatError(`licence file is ${size} bytes, limit ${MAX_FILE_BYTES}`);
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    log.error(`[license] licence file is not JSON: ${err.message}`);
    throw new LicenseFormatError(`licence file is not JSON: ${err.message}`);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new LicenseFormatError('licence file is not a JSON object');
  if (obj.format !== FORMAT) throw new LicenseFormatError(`format is ${JSON.stringify(obj.format)}, expected ${FORMAT}`);
  if (typeof obj.payload !== 'string') throw new LicenseFormatError('payload must be a string');
  if (!Array.isArray(obj.signatures)) throw new LicenseFormatError('signatures must be an array');
  for (const s of obj.signatures) {
    const ok = s && typeof s === 'object' && typeof s.alg === 'string' && typeof s.kid === 'string'
      && typeof s.sig === 'string' && B64URL.test(s.sig);
    if (!ok) throw new LicenseFormatError('each signature needs string alg, kid and base64url sig');
  }
  for (const alg of REQUIRED_ALGS) {
    if (obj.signatures.filter((s) => s.alg === alg).length > 1) throw new LicenseFormatError(`duplicate ${alg} signature`);
  }
  return { payload: obj.payload, signatures: obj.signatures };
}
```

- [ ] **Step 6: Run the tests**

Run: `node --test test/format.test.mjs` → Expected: all PASS.

- [ ] **Step 7: Pin the date semantics in the design spec (cofiswarmdev)**

In `~/cofiswarmdev/docs/superpowers/specs/2026-10-02-pq-licensing-design.md` §4.1, change the `issued` and `expires` rows to:
```
| `issued` | UTC timestamp `YYYY-MM-DDTHH:MM:SSZ` | required; when two files share an `id`, the later `issued` wins |
| `expires` | calendar date `YYYY-MM-DD` \| `null` | `null` = perpetual; good through the whole `expires` day, UTC |
```
and add under §4.2 step 4: "`end` is 00:00 UTC on the day after `expires`. The normative text is `coficube-licensing/spec/license-format.md`."

- [ ] **Step 8: Commit (both repos)**

```bash
cd ~/coficube-licensing && git add -A && git commit -m "Scaffold coficube-licensing: format spec and envelope parsing"
cd ~/cofiswarmdev && git add docs/superpowers/specs/2026-10-02-pq-licensing-design.md && git commit -m "Pin licence date semantics in the PQ licensing spec"
```
(End each commit message with the `Co-Authored-By` line from the session's attribution instructions.)

---

### Task 2: Payload schema (`payload.mjs`)

**Files:** Create `src/payload.mjs`, `test/payload.test.mjs`

**Interfaces:**
- Produces: `ON_EXPIRY = ['warn','degrade','stop']`, `PayloadSchema` (Zod, discriminated on `product`),
  `parsePayload(str, { log = console } = {}) → { ok: true, payload } | { ok: false, detail }`, `formatIssues(zodError) → string`.

- [ ] **Step 1: Write the failing test** `test/payload.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PayloadSchema, parsePayload, ON_EXPIRY } from '../src/payload.mjs';

const desk = {
  v: 1, id: 'lic_00000000-0000-4000-8000-000000000001', product: 'desktop', edition: 'pro',
  licensee: { name: 'Jane Doe', email: 'jane@example.com' }, issued: '2026-10-02T12:00:00Z',
};
const srv = { ...desk, product: 'server', licensee: { org: 'Acme Ltd', email: 'it@acme.example' }, expires: '2027-12-31' };

test('applies defaults', () => {
  const p = PayloadSchema.parse(desk);
  assert.equal(p.expires, null);
  assert.equal(p.grace_days, 14);
  assert.equal(p.on_expiry, 'warn');
  assert.deepEqual(p.limits, {});
  assert.deepEqual(p.features, []);
  assert.equal(p.device_fp, null);
});

test('server needs org, desktop needs name', () => {
  assert.equal(PayloadSchema.safeParse(srv).success, true);
  assert.equal(PayloadSchema.safeParse({ ...srv, licensee: { name: 'X', email: 'a@b' } }).success, false);
  assert.equal(PayloadSchema.safeParse({ ...desk, licensee: { org: 'X', email: 'a@b' } }).success, false);
});

test('unknown on_expiry is accepted (verifier falls back), known list is exported', () => {
  assert.deepEqual(ON_EXPIRY, ['warn', 'degrade', 'stop']);
  assert.equal(PayloadSchema.parse({ ...desk, on_expiry: 'shutdown-now' }).on_expiry, 'shutdown-now');
});

test('unknown fields are stripped, not rejected', () => {
  assert.equal('foo' in PayloadSchema.parse({ ...desk, foo: 1 }), false);
});

for (const [name, patch] of [
  ['v 2', { v: 2 }],
  ['bad id', { id: 'lic_1' }],
  ['issued with millis', { issued: '2026-10-02T12:00:00.000Z' }],
  ['issued not UTC', { issued: '2026-10-02T12:00:00+01:00' }],
  ['expires not a calendar date', { expires: '2027-02-30' }],
  ['expires with time', { expires: '2027-02-01T00:00:00Z' }],
  ['grace_days string', { grace_days: '14' }],
  ['grace_days negative', { grace_days: -1 }],
  ['email without @', { licensee: { name: 'J', email: 'jane' } }],
  ['seats zero', { limits: { seats: 0 } }],
  ['product cloud', { product: 'cloud' }],
]) {
  test(`rejects ${name}`, () => assert.equal(PayloadSchema.safeParse({ ...desk, ...patch }).success, false));
}

test('parsePayload reports JSON and schema failures as detail strings', () => {
  const quiet = { error() {}, warn() {} };
  assert.equal(parsePayload('nope', { log: quiet }).ok, false);
  const r = parsePayload(JSON.stringify({ ...desk, grace_days: '14' }), { log: quiet });
  assert.equal(r.ok, false);
  assert.match(r.detail, /grace_days/);
  assert.equal(parsePayload(JSON.stringify(desk)).ok, true);
});

test('non-ASCII licensee names are fine', () => {
  assert.equal(PayloadSchema.safeParse({ ...desk, licensee: { name: 'Zoë Ångström — 東京', email: 'z@example.jp' } }).success, true);
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node --test test/payload.test.mjs` → Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/payload.mjs`**

```js
// Payload v1 schema (spec/license-format.md "Payload v1"). Shared by the issuer and the reference verifier.
import { z } from 'zod';

export const ON_EXPIRY = ['warn', 'degrade', 'stop'];

const text = z.string().min(1).max(200);
const email = z.string().max(200).regex(/^[^@\s]+@[^@\s]+$/, 'must look like an email address');
const isCalendarDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').refine(isCalendarDate, 'not a calendar date');
const utcTimestamp = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'must be YYYY-MM-DDTHH:MM:SSZ')
  .refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s.replace('Z', '.000Z'), 'not a valid time');

const common = {
  v: z.literal(1),
  id: z.string().regex(/^lic_[0-9a-f-]{36}$/),
  edition: text,
  issued: utcTimestamp,
  expires: date.nullable().default(null),
  grace_days: z.number().int().min(0).max(365).default(14),
  on_expiry: z.string().min(1).max(32).default('warn'),
  limits: z.object({
    seats: z.number().int().positive().optional(),
    nodes: z.number().int().positive().optional(),
  }).default({}),
  features: z.array(z.string().min(1).max(64)).max(64).default([]),
  device_fp: z.string().min(1).max(128).nullable().default(null),
};

export const PayloadSchema = z.discriminatedUnion('product', [
  z.object({ ...common, product: z.literal('desktop'), licensee: z.object({ name: text, email }) }),
  z.object({ ...common, product: z.literal('server'), licensee: z.object({ org: text, email }) }),
]);

export function formatIssues(error) {
  return error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
}

/** Parse a payload JSON string. Never throws. */
export function parsePayload(str, { log = console } = {}) {
  let raw;
  try {
    raw = JSON.parse(str);
  } catch (err) {
    log.error(`[license] payload is not JSON: ${err.message}`);
    return { ok: false, detail: `payload is not JSON: ${err.message}` };
  }
  const r = PayloadSchema.safeParse(raw);
  return r.success ? { ok: true, payload: r.data } : { ok: false, detail: formatIssues(r.error) };
}
```

- [ ] **Step 4: Run the tests** — `node --test test/payload.test.mjs` → all PASS.

- [ ] **Step 5: Commit** — `git add -A && git commit -m "Add payload v1 schema"` (+ Co-Authored-By line).

---

### Task 3: Keys and `keygen`

**Files:** Create `src/keys.mjs`, `bin/keygen.mjs`, `test/keys.test.mjs`

**Interfaces:**
- Produces:
  - `KID_RE`
  - `generateKeyPair(kid) → { kid, private: { ed25519: KeyObject, mldsa65: KeyObject }, public: Bundle }`
  - `writeKeyPair(dir, pair) → { ed25519Path, mldsaPath, publicPath }` (throws if any file exists)
  - `loadPrivateKeys(dir, kid) → { kid, ed25519, mldsa65 }`
  - `importPublicBundle(bundle) → { kid, 'Ed25519': KeyObject, 'ML-DSA-65': KeyObject }`
  - Bundle = `{ kid, keys: [jwkEd25519, jwkMlDsa65] }`.

- [ ] **Step 1: Write the failing test** `test/keys.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { KID_RE, generateKeyPair, writeKeyPair, loadPrivateKeys, importPublicBundle } from '../src/keys.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfl-keys-'));
const msg = Buffer.from('hello');

test('kid pattern', () => {
  for (const k of ['desktop-2026-10', 'server-2027-01b', 'test-2026-10']) assert.match(k, KID_RE);
  for (const k of ['cloud-2026-10', 'desktop-26-10', 'desktop-2026-10-x']) assert.doesNotMatch(k, KID_RE);
  assert.throws(() => generateKeyPair('bad'), /kid/);
});

test('write, load and import round-trip; private files are 0600', () => {
  const dir = tmp();
  const pair = generateKeyPair('desktop-2026-10');
  const paths = writeKeyPair(dir, pair);
  assert.equal(fs.statSync(paths.ed25519Path).mode & 0o777, 0o600);
  assert.equal(fs.statSync(paths.mldsaPath).mode & 0o777, 0o600);
  const priv = loadPrivateKeys(dir, 'desktop-2026-10');
  const pub = importPublicBundle(JSON.parse(fs.readFileSync(paths.publicPath, 'utf8')));
  assert.equal(pub.kid, 'desktop-2026-10');
  assert.ok(crypto.verify(null, msg, pub.Ed25519, crypto.sign(null, msg, priv.ed25519)));
  assert.ok(crypto.verify(null, msg, pub['ML-DSA-65'], crypto.sign(null, msg, priv.mldsa65)));
});

test('public bundle is JWK with draft-JOSE names and no private material', () => {
  const b = generateKeyPair('server-2026-10').public;
  assert.deepEqual(b.keys.map((k) => [k.kty, k.alg, k.kid, k.use]),
    [['OKP', 'Ed25519', 'server-2026-10', 'sig'], ['AKP', 'ML-DSA-65', 'server-2026-10', 'sig']]);
  assert.ok(b.keys.every((k) => !('d' in k) && !('priv' in k)));
});

test('writeKeyPair refuses to overwrite an existing key (Review Focus 3)', () => {
  const dir = tmp();
  writeKeyPair(dir, generateKeyPair('desktop-2026-10'));
  const before = fs.readFileSync(path.join(dir, 'desktop-2026-10.ed25519.pem'), 'utf8');
  assert.throws(() => writeKeyPair(dir, generateKeyPair('desktop-2026-10')), /refusing to overwrite/);
  assert.equal(fs.readFileSync(path.join(dir, 'desktop-2026-10.ed25519.pem'), 'utf8'), before);
});

test('importPublicBundle rejects a wrong key type under the ML-DSA slot', () => {
  const b = generateKeyPair('test-2026-10').public;
  b.keys[1] = { ...b.keys[0], alg: 'ML-DSA-65' };
  assert.throws(() => importPublicBundle(b), /ML-DSA-65/);
});

test('keygen CLI writes keys and refuses a second run', () => {
  const dir = tmp();
  const run = () => spawnSync(process.execPath, ['bin/keygen.mjs', '--kid', 'desktop-2026-10', '--out', dir], { encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'desktop-2026-10.public.json')));
  const second = run();
  assert.equal(second.status, 1);
  assert.match(second.stderr, /refusing to overwrite/);
});
```

- [ ] **Step 2: Run it to make sure it fails** — `node --test test/keys.test.mjs` → FAIL, module not found.

- [ ] **Step 3: Implement `src/keys.mjs`**

```js
// Key pairs: one Ed25519 + one ML-DSA-65 key under a shared kid (spec §7).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const KID_RE = /^(desktop|server|test)-\d{4}-\d{2}[a-z]?$/;

function assertKid(kid) {
  if (typeof kid !== 'string' || !KID_RE.test(kid)) throw new Error(`invalid kid ${JSON.stringify(kid)}; expected ${KID_RE}`);
}

const filesFor = (dir, kid) => ({
  ed25519Path: path.join(dir, `${kid}.ed25519.pem`),
  mldsaPath: path.join(dir, `${kid}.mldsa65.pem`),
  publicPath: path.join(dir, `${kid}.public.json`),
});

function publicBundle(kid, edPub, mlPub) {
  return {
    kid,
    keys: [
      { ...edPub.export({ format: 'jwk' }), alg: 'Ed25519', use: 'sig', kid },
      { ...mlPub.export({ format: 'jwk' }), use: 'sig', kid },
    ],
  };
}

export function generateKeyPair(kid) {
  assertKid(kid);
  const ed = crypto.generateKeyPairSync('ed25519');
  const ml = crypto.generateKeyPairSync('ml-dsa-65');
  return { kid, private: { ed25519: ed.privateKey, mldsa65: ml.privateKey }, public: publicBundle(kid, ed.publicKey, ml.publicKey) };
}

export function writeKeyPair(dir, pair) {
  const p = filesFor(dir, pair.kid);
  const existing = Object.values(p).filter((f) => fs.existsSync(f));
  if (existing.length) throw new Error(`refusing to overwrite existing key files: ${existing.join(', ')}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pem = (k) => k.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(p.ed25519Path, pem(pair.private.ed25519), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(p.mldsaPath, pem(pair.private.mldsa65), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(p.publicPath, `${JSON.stringify(pair.public, null, 2)}\n`, { mode: 0o644, flag: 'wx' });
  return p;
}

function expectType(key, type, label) {
  if (key.asymmetricKeyType !== type) throw new Error(`${label}: expected ${type} key, got ${key.asymmetricKeyType}`);
  return key;
}

export function loadPrivateKeys(dir, kid) {
  assertKid(kid);
  const p = filesFor(dir, kid);
  return {
    kid,
    ed25519: expectType(crypto.createPrivateKey(fs.readFileSync(p.ed25519Path, 'utf8')), 'ed25519', p.ed25519Path),
    mldsa65: expectType(crypto.createPrivateKey(fs.readFileSync(p.mldsaPath, 'utf8')), 'ml-dsa-65', p.mldsaPath),
  };
}

export function importPublicBundle(bundle) {
  assertKid(bundle?.kid);
  const find = (alg) => {
    const jwk = bundle.keys?.find((k) => k.alg === alg);
    if (!jwk) throw new Error(`bundle ${bundle.kid}: no ${alg} key`);
    const { alg: _a, use: _u, kid: _k, ...material } = jwk;
    const type = alg === 'Ed25519' ? 'ed25519' : 'ml-dsa-65';
    let key;
    try {
      key = crypto.createPublicKey({ key: alg === 'ML-DSA-65' ? { ...material, alg } : material, format: 'jwk' });
    } catch (err) {
      console.error(`[keys] bundle ${bundle.kid}: cannot import ${alg} key: ${err.message}`);
      throw new Error(`bundle ${bundle.kid}: cannot import ${alg} key: ${err.message}`);
    }
    return expectType(key, type, `bundle ${bundle.kid} ${alg}`);
  };
  return { kid: bundle.kid, Ed25519: find('Ed25519'), 'ML-DSA-65': find('ML-DSA-65') };
}
```

- [ ] **Step 4: Implement `bin/keygen.mjs`**

```js
#!/usr/bin/env node
// Usage: node bin/keygen.mjs --kid desktop-2026-10 --out keys/
import { generateKeyPair, writeKeyPair } from '../src/keys.mjs';

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const kid = opt('kid');
const out = opt('out') ?? 'keys';
if (!kid) {
  console.error('usage: keygen --kid <desktop|server|test>-YYYY-MM[a-z] [--out keys/]');
  process.exit(1);
}
try {
  const p = writeKeyPair(out, generateKeyPair(kid));
  console.log(`[keygen] wrote ${p.ed25519Path} and ${p.mldsaPath} (SECRET, 0600) and ${p.publicPath} (embed in the product)`);
} catch (err) {
  console.error(`[keygen] ${err.message}`);
  process.exit(1);
}
```

- [ ] **Step 5: Run the tests** — `node --test test/keys.test.mjs` → all PASS.

- [ ] **Step 6: Commit** — `git add -A && git commit -m "Add hybrid key generation and JWK public bundles"` (+ Co-Authored-By).

---

### Task 4: Signing and reference verification, signature and payload stages (`sign.mjs`, `verify.mjs`)

**Files:** Create `src/sign.mjs`, `src/verify.mjs`, `test/verify.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `signPayloadString(payloadStr, priv) → string` (`.cflic` text), `signPayload(payloadObj, priv) → string`,
    where `priv = { kid, ed25519, mldsa65 }`
  - `verifyLicense(text, { keys, product, deviceFp = null, now = new Date(), log = console }) → Result`,
    where `keys` = array of `importPublicBundle` results.
  - In this task an `expires: null` licence returns `{ state: 'valid', claims, policy, policyFallback }`; Task 5 adds the date states.

- [ ] **Step 1: Write the failing test** `test/verify.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, importPublicBundle } from '../src/keys.mjs';
import { signPayload, signPayloadString } from '../src/sign.mjs';
import { verifyLicense } from '../src/verify.mjs';

const quiet = { error() {}, warn() {} };
const kp = generateKeyPair('test-2026-10');
const priv = { kid: kp.kid, ...kp.private };
const keys = [importPublicBundle(kp.public)];
const desk = {
  v: 1, id: 'lic_00000000-0000-4000-8000-000000000001', product: 'desktop', edition: 'pro',
  licensee: { name: 'Jane Doe', email: 'jane@example.com' }, issued: '2026-10-02T12:00:00Z', expires: null,
};
const check = (text, extra = {}) => verifyLicense(text, { keys, product: 'desktop', log: quiet, ...extra });
const edit = (text, fn) => { const e = JSON.parse(text); fn(e); return JSON.stringify(e); };

test('valid perpetual desktop licence', () => {
  const r = check(signPayload(desk, priv));
  assert.equal(r.state, 'valid');
  assert.equal(r.claims.licensee.name, 'Jane Doe');
  assert.equal(r.policy, 'warn');
  assert.equal(r.policyFallback, false);
});

test('each signature is required and checked', () => {
  const good = signPayload(desk, priv);
  for (const alg of ['Ed25519', 'ML-DSA-65']) {
    const dropped = edit(good, (e) => { e.signatures = e.signatures.filter((s) => s.alg !== alg); });
    assert.equal(check(dropped).reason, 'invalid:signature', `missing ${alg}`);
    const flipped = edit(good, (e) => {
      const s = e.signatures.find((x) => x.alg === alg);
      const b = Buffer.from(s.sig, 'base64url'); b[0] ^= 1; s.sig = b.toString('base64url');
    });
    assert.equal(check(flipped).reason, 'invalid:signature', `tampered ${alg}`);
  }
});

test('tampered payload fails the signature stage', () => {
  const t = edit(signPayload(desk, priv), (e) => { e.payload = e.payload.replace('"pro"', '"enterprise"'); });
  assert.equal(check(t).reason, 'invalid:signature');
});

test('unknown kid and empty key set fail the signature stage', () => {
  const other = generateKeyPair('test-2026-11');
  assert.equal(check(signPayload(desk, { kid: other.kid, ...other.private })).reason, 'invalid:signature');
  assert.equal(check(signPayload(desk, priv), { keys: [] }).reason, 'invalid:signature');
});

test('format, payload, product and device stages', () => {
  assert.equal(check('{oops').reason, 'invalid:format');
  assert.equal(check(signPayloadString('hello', priv)).reason, 'invalid:payload');
  assert.equal(check(signPayload({ ...desk, grace_days: '14' }, priv)).reason, 'invalid:payload');
  assert.equal(check(signPayload(desk, priv), { product: 'server' }).reason, 'invalid:product');
  const locked = signPayload({ ...desk, device_fp: 'fp-AAA' }, priv);
  assert.equal(check(locked, { deviceFp: 'fp-BBB' }).reason, 'invalid:device');
  assert.equal(check(locked, { deviceFp: null }).reason, 'invalid:device');
  assert.equal(check(locked, { deviceFp: 'fp-AAA' }).state, 'valid');
});

test('invalid results are logged with the reason', () => {
  const lines = [];
  verifyLicense('{oops', { keys, product: 'desktop', log: { error: (m) => lines.push(m), warn() {} } });
  assert.ok(lines.some((l) => /invalid:format/.test(l)), lines.join('\n'));
  assert.ok(lines.every((l) => l.startsWith('[license]')));
});

test('extra unknown-algorithm signature is ignored', () => {
  const t = edit(signPayload(desk, priv), (e) => { e.signatures.push({ alg: 'SLH-DSA-SHA2-128s', kid: 'x', sig: 'AAAA' }); });
  assert.equal(check(t).state, 'valid');
});
```

- [ ] **Step 2: Run it to make sure it fails** — `node --test test/verify.test.mjs` → FAIL, module not found.

- [ ] **Step 3: Implement `src/sign.mjs`**

```js
// Produce a .cflic file. Does NOT validate the payload: the issuer validates; the vector generator needs bad payloads.
import crypto from 'node:crypto';
import { b64url, signedMessage, serializeEnvelope } from './format.mjs';

export function signPayloadString(payload, priv) {
  if (!priv?.kid || !priv.ed25519 || !priv.mldsa65) throw new Error('signPayloadString: priv must be { kid, ed25519, mldsa65 }');
  const msg = signedMessage(payload);
  return serializeEnvelope(payload, [
    { alg: 'Ed25519', kid: priv.kid, sig: b64url.encode(crypto.sign(null, msg, priv.ed25519)) },
    { alg: 'ML-DSA-65', kid: priv.kid, sig: b64url.encode(crypto.sign(null, msg, priv.mldsa65)) },
  ]);
}

export function signPayload(payloadObj, priv) {
  return signPayloadString(JSON.stringify(payloadObj), priv);
}
```

- [ ] **Step 4: Implement `src/verify.mjs`** (this version returns `state: 'valid'` for every licence that passes; Task 5 adds the date states)

```js
// Reference verifier (spec/license-format.md "Verification"). Product verifiers must agree with it on every vector.
import crypto from 'node:crypto';
import { REQUIRED_ALGS, b64url, signedMessage, parseEnvelope } from './format.mjs';
import { parsePayload, ON_EXPIRY } from './payload.mjs';

function effectivePolicy(onExpiry) {
  return ON_EXPIRY.includes(onExpiry) ? { policy: onExpiry, policyFallback: false } : { policy: 'warn', policyFallback: true };
}

export function verifyLicense(text, { keys, product, deviceFp = null, now = new Date(), log = console }) {
  const fail = (reason, detail) => {
    log.error(`[license] ${reason}: ${detail}`);
    return { state: 'invalid', reason, detail };
  };

  let env;
  try {
    env = parseEnvelope(text, { log });
  } catch (err) {
    return fail('invalid:format', err.message);
  }

  const byKid = new Map(keys.map((k) => [k.kid, k]));
  const msg = signedMessage(env.payload);
  for (const alg of REQUIRED_ALGS) {
    const entry = env.signatures.find((s) => s.alg === alg);
    if (!entry) return fail('invalid:signature', `missing ${alg} signature`);
    const key = byKid.get(entry.kid)?.[alg];
    if (!key) return fail('invalid:signature', `${alg} kid ${entry.kid} is not trusted by this product`);
    let ok = false;
    try {
      ok = crypto.verify(null, msg, key, b64url.decode(entry.sig));
    } catch (err) {
      log.error(`[license] ${alg} verify threw: ${err.message}`);
    }
    if (!ok) return fail('invalid:signature', `${alg} signature does not verify`);
  }

  const parsed = parsePayload(env.payload, { log });
  if (!parsed.ok) return fail('invalid:payload', parsed.detail);
  const claims = parsed.payload;
  if (claims.product !== product) return fail('invalid:product', `licence is for ${claims.product}, this is ${product}`);
  if (claims.device_fp !== null && claims.device_fp !== deviceFp) return fail('invalid:device', 'licence is locked to another machine');

  const { policy, policyFallback } = effectivePolicy(claims.on_expiry);
  if (policyFallback) log.warn(`[license] unknown on_expiry ${JSON.stringify(claims.on_expiry)}; using warn`);
  return { state: 'valid', claims, policy, policyFallback };
}
```

- [ ] **Step 5: Run the tests** — `node --test test/verify.test.mjs` → all PASS. Then `npm test` → all PASS.

- [ ] **Step 6: Commit** — `git add -A && git commit -m "Add hybrid signing and reference verifier"` (+ Co-Authored-By).

---

### Task 5: Expiry states (`status.mjs`) wired into the verifier

**Files:** Create `src/status.mjs`, `test/status.test.mjs`; Modify `src/verify.mjs` (move `effectivePolicy` into `status.mjs`, add the state computation)

**Interfaces:**
- Produces: `EXPIRING_DAYS = 30`, `expiryState({ expires, grace_days }, now: Date) → 'valid'|'expiring'|'grace'|'expired'`,
  `effectivePolicy(onExpiry) → { policy, policyFallback }`.
- `verifyLicense` now returns the computed state instead of always `'valid'`.

- [ ] **Step 1: Write the failing test** `test/status.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expiryState, effectivePolicy, EXPIRING_DAYS } from '../src/status.mjs';

const at = (iso) => new Date(iso);
const lic = (expires, grace_days = 14) => ({ expires, grace_days });

test('perpetual is always valid', () => assert.equal(expiryState(lic(null), at('2099-01-01T00:00:00Z')), 'valid'));

test('day boundary is UTC and inclusive of the expires day (Review Focus 2)', () => {
  assert.equal(expiryState(lic('2027-01-31'), at('2027-01-31T23:59:59Z')), 'expiring');
  assert.equal(expiryState(lic('2027-01-31'), at('2027-02-01T00:00:00Z')), 'grace');
  // same instant written with an offset is the same answer
  assert.equal(expiryState(lic('2027-01-31'), at('2027-02-01T09:00:00+09:00')), 'grace');
});

test('expiring window starts exactly 30 days before end', () => {
  assert.equal(EXPIRING_DAYS, 30);
  // end = 2027-02-01T00:00Z; end - 30d = 2027-01-02T00:00Z
  assert.equal(expiryState(lic('2027-01-31'), at('2027-01-01T23:59:59Z')), 'valid');
  assert.equal(expiryState(lic('2027-01-31'), at('2027-01-02T00:00:00Z')), 'expiring');
});

test('grace then expired; grace_days 0 skips grace', () => {
  assert.equal(expiryState(lic('2027-01-31', 14), at('2027-02-14T23:59:59Z')), 'grace');
  assert.equal(expiryState(lic('2027-01-31', 14), at('2027-02-15T00:00:00Z')), 'expired');
  assert.equal(expiryState(lic('2027-01-31', 0), at('2027-02-01T00:00:00Z')), 'expired');
});

test('policy fallback', () => {
  assert.deepEqual(effectivePolicy('stop'), { policy: 'stop', policyFallback: false });
  assert.deepEqual(effectivePolicy('shutdown-now'), { policy: 'warn', policyFallback: true });
});
```

Append to `test/verify.test.mjs`:
```js
test('verifier reports date states', () => {
  const now = new Date('2027-01-15T00:00:00Z');
  const srvPriv = priv; // test key signs any product; product check uses the payload
  const srv = { ...desk, product: 'server', licensee: { org: 'Acme Ltd', email: 'it@acme.example' } };
  const s = (expires, extra = {}) => verifyLicense(signPayload({ ...srv, expires, ...extra }, srvPriv),
    { keys, product: 'server', now, log: quiet });
  assert.equal(s('2027-12-31').state, 'valid');
  assert.equal(s('2027-02-10').state, 'expiring');
  assert.equal(s('2027-01-10').state, 'grace');
  const ex = s('2026-12-01', { on_expiry: 'stop' });
  assert.equal(ex.state, 'expired');
  assert.equal(ex.policy, 'stop');
});
```

- [ ] **Step 2: Run them to make sure they fail** — `node --test test/status.test.mjs test/verify.test.mjs` → FAIL (`status.mjs` missing; date test gets `valid`).

- [ ] **Step 3: Implement `src/status.mjs`**

```js
// Expiry state and effective policy (spec/license-format.md steps 4–5).
import { ON_EXPIRY } from './payload.mjs';

const DAY_MS = 86_400_000;
export const EXPIRING_DAYS = 30;

/** `end` = 00:00 UTC on the day after `expires`: the licence is good for its whole expires day. */
export function expiryState({ expires, grace_days }, now) {
  if (expires === null) return 'valid';
  const end = Date.parse(`${expires}T00:00:00Z`) + DAY_MS;
  const t = now.getTime();
  if (t < end - EXPIRING_DAYS * DAY_MS) return 'valid';
  if (t < end) return 'expiring';
  if (t < end + grace_days * DAY_MS) return 'grace';
  return 'expired';
}

export function effectivePolicy(onExpiry) {
  return ON_EXPIRY.includes(onExpiry)
    ? { policy: onExpiry, policyFallback: false }
    : { policy: 'warn', policyFallback: true };
}
```

- [ ] **Step 4: Update `src/verify.mjs`**: delete the local `effectivePolicy` function and the `ON_EXPIRY` import, add `import { expiryState, effectivePolicy } from './status.mjs';`, and replace the final `return` with:

```js
  return { state: expiryState(claims, now), claims, policy, policyFallback };
```

- [ ] **Step 5: Run the tests** — `npm test` → all PASS.

- [ ] **Step 6: Commit** — `git add -A && git commit -m "Add expiry states and policy fallback"` (+ Co-Authored-By).

---

### Task 6: Shared test vectors

**Files:** Create `bin/make-vectors.mjs`, `test/vectors.test.mjs`; Generate `spec/vectors/*.cflic`, `spec/vectors/expected.json`, `spec/vectors/test-public-keys.json`

**Interfaces:**
- Consumes: `generateKeyPair`, `signPayload`, `signPayloadString`, `verifyLicense`, `importPublicBundle`.
- Produces: `expected.json` = `{ now, cases: [{ name, file, product, deviceFp, keyset: 'test'|'empty', expect: { state, reason?, policy?, policyFallback? } }] }`.
  This file and the `.cflic` files are what Phase 2 (Desktop) and the Go project copy.

- [ ] **Step 1: Write the failing test** `test/vectors.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importPublicBundle } from '../src/keys.mjs';
import { verifyLicense } from '../src/verify.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'spec', 'vectors');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const expected = JSON.parse(read('expected.json'));
const testKeys = [importPublicBundle(JSON.parse(read('test-public-keys.json')))];
const quiet = { error() {}, warn() {} };

for (const c of expected.cases) {
  test(`vector ${c.name}`, () => {
    const r = verifyLicense(read(c.file), {
      keys: c.keyset === 'test' ? testKeys : [], product: c.product, deviceFp: c.deviceFp,
      now: new Date(expected.now), log: quiet,
    });
    for (const [k, v] of Object.entries(c.expect)) assert.equal(r[k], v, `${c.name}: ${k}`);
  });
}

test('vectors cover every state and reason', () => {
  const seen = new Set(expected.cases.map((c) => c.expect.reason ?? c.expect.state));
  for (const x of ['valid', 'expiring', 'grace', 'expired', 'invalid:format', 'invalid:signature',
    'invalid:payload', 'invalid:product', 'invalid:device']) assert.ok(seen.has(x), `no vector for ${x}`);
});

test('no vector uses a non-test kid', () => {
  for (const c of expected.cases) {
    if (c.name === 'bad-json') continue; // not JSON by design
    for (const s of JSON.parse(read(c.file)).signatures) {
      if (['Ed25519', 'ML-DSA-65'].includes(s.alg)) assert.match(s.kid, /^test-/, c.name);
    }
  }
});
```

- [ ] **Step 2: Run it to make sure it fails** — `node --test test/vectors.test.mjs` → FAIL, `ENOENT … expected.json`.

- [ ] **Step 3: Implement `bin/make-vectors.mjs`**

```js
#!/usr/bin/env node
// Regenerates spec/vectors/. ML-DSA signatures are randomised, so every run changes the bytes:
// run only when the format or the case list changes, and commit the result together with expected.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPair } from '../src/keys.mjs';
import { signPayload, signPayloadString } from '../src/sign.mjs';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'spec', 'vectors');
const NOW = '2027-01-15T00:00:00Z';
const kp = generateKeyPair('test-2026-10');
const stranger = generateKeyPair('test-2026-11');
const priv = { kid: kp.kid, ...kp.private };
const strangerPriv = { kid: stranger.kid, ...stranger.private };

const desk = {
  v: 1, id: 'lic_00000000-0000-4000-8000-000000000001', product: 'desktop', edition: 'pro',
  licensee: { name: 'Jane Doe', email: 'jane@example.com' }, issued: '2026-10-02T12:00:00Z',
  expires: null, grace_days: 14, on_expiry: 'warn', limits: {}, features: [], device_fp: null,
};
const srv = { ...desk, id: 'lic_00000000-0000-4000-8000-000000000002', product: 'server',
  licensee: { org: 'Acme Defence Ltd', email: 'it@acme.example' }, expires: '2027-12-31', limits: { nodes: 8 } };

const edit = (text, fn) => { const e = JSON.parse(text); fn(e); return `${JSON.stringify(e, null, 2)}\n`; };
const flip = (alg) => (e) => {
  const s = e.signatures.find((x) => x.alg === alg);
  const b = Buffer.from(s.sig, 'base64url'); b[0] ^= 1; s.sig = b.toString('base64url');
};
const drop = (alg) => (e) => { e.signatures = e.signatures.filter((x) => x.alg !== alg); };
const D = 'desktop';
const S = 'server';

// [name, product to check as, deviceFp, keyset, file text, expect]
const cases = [
  ['valid-desktop-perpetual', D, null, 'test', signPayload(desk, priv), { state: 'valid', policy: 'warn', policyFallback: false }],
  ['valid-server', S, null, 'test', signPayload(srv, priv), { state: 'valid' }],
  ['valid-unicode', D, null, 'test', signPayload({ ...desk, licensee: { name: 'Zoë Ångström — 東京', email: 'z@example.jp' } }, priv), { state: 'valid' }],
  ['valid-unknown-field', D, null, 'test', signPayload({ ...desk, future_field: 1 }, priv), { state: 'valid' }],
  ['valid-extra-alg', D, null, 'test', edit(signPayload(desk, priv), (e) => e.signatures.push({ alg: 'SLH-DSA-SHA2-128s', kid: kp.kid, sig: 'AAAA' })), { state: 'valid' }],
  ['valid-device-match', D, 'fp-AAA', 'test', signPayload({ ...desk, device_fp: 'fp-AAA' }, priv), { state: 'valid' }],
  ['expiring-server', S, null, 'test', signPayload({ ...srv, expires: '2027-02-10' }, priv), { state: 'expiring' }],
  ['grace-server', S, null, 'test', signPayload({ ...srv, expires: '2027-01-10' }, priv), { state: 'grace' }],
  ['expired-warn', S, null, 'test', signPayload({ ...srv, expires: '2026-12-01' }, priv), { state: 'expired', policy: 'warn', policyFallback: false }],
  ['expired-degrade', S, null, 'test', signPayload({ ...srv, expires: '2026-12-01', on_expiry: 'degrade' }, priv), { state: 'expired', policy: 'degrade' }],
  ['expired-stop', S, null, 'test', signPayload({ ...srv, expires: '2026-12-01', on_expiry: 'stop' }, priv), { state: 'expired', policy: 'stop' }],
  ['expired-unknown-policy', S, null, 'test', signPayload({ ...srv, expires: '2026-12-01', on_expiry: 'shutdown-now' }, priv), { state: 'expired', policy: 'warn', policyFallback: true }],
  ['tampered-ed25519', D, null, 'test', edit(signPayload(desk, priv), flip('Ed25519')), { state: 'invalid', reason: 'invalid:signature' }],
  ['tampered-mldsa', D, null, 'test', edit(signPayload(desk, priv), flip('ML-DSA-65')), { state: 'invalid', reason: 'invalid:signature' }],
  ['tampered-payload', D, null, 'test', edit(signPayload(desk, priv), (e) => { e.payload = e.payload.replace('"pro"', '"enterprise"'); }), { state: 'invalid', reason: 'invalid:signature' }],
  ['missing-ed25519', D, null, 'test', edit(signPayload(desk, priv), drop('Ed25519')), { state: 'invalid', reason: 'invalid:signature' }],
  ['missing-mldsa', D, null, 'test', edit(signPayload(desk, priv), drop('ML-DSA-65')), { state: 'invalid', reason: 'invalid:signature' }],
  ['unknown-kid', D, null, 'test', signPayload(desk, strangerPriv), { state: 'invalid', reason: 'invalid:signature' }],
  ['test-kid-on-empty-keyset', D, null, 'empty', signPayload(desk, priv), { state: 'invalid', reason: 'invalid:signature' }],
  ['wrong-product', S, null, 'test', signPayload(desk, priv), { state: 'invalid', reason: 'invalid:product' }],
  ['device-mismatch', D, 'fp-BBB', 'test', signPayload({ ...desk, device_fp: 'fp-AAA' }, priv), { state: 'invalid', reason: 'invalid:device' }],
  ['oversize', D, null, 'test', signPayload({ ...desk, padding: 'x'.repeat(20000) }, priv), { state: 'invalid', reason: 'invalid:format' }],
  ['bad-json', D, null, 'test', 'not json at all\n', { state: 'invalid', reason: 'invalid:format' }],
  ['wrong-format-string', D, null, 'test', edit(signPayload(desk, priv), (e) => { e.format = 'cofiswarm-license/2'; }), { state: 'invalid', reason: 'invalid:format' }],
  ['duplicate-ed25519', D, null, 'test', edit(signPayload(desk, priv), (e) => e.signatures.push({ ...e.signatures[0] })), { state: 'invalid', reason: 'invalid:format' }],
  ['payload-not-json', D, null, 'test', signPayloadString('hello', priv), { state: 'invalid', reason: 'invalid:payload' }],
  ['bad-payload-types', D, null, 'test', signPayload({ ...desk, grace_days: '14' }, priv), { state: 'invalid', reason: 'invalid:payload' }],
];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'test-public-keys.json'), `${JSON.stringify(kp.public, null, 2)}\n`);
const index = cases.map(([name, product, deviceFp, keyset, text, expect]) => {
  const file = `${name}.cflic`;
  fs.writeFileSync(path.join(out, file), text);
  return { name, file, product, deviceFp, keyset, expect };
});
fs.writeFileSync(path.join(out, 'expected.json'), `${JSON.stringify({ now: NOW, cases: index }, null, 2)}\n`);
console.log(`[make-vectors] wrote ${index.length} vectors to ${out}`);
```

- [ ] **Step 4: Generate and run**

Run: `node bin/make-vectors.mjs && node --test test/vectors.test.mjs`
Expected: `wrote 27 vectors`, all PASS.

- [ ] **Step 5: Hand-check three expectations against the spec** (the generator and verifier share an author, so check these by hand):
  - `expiring-server`: expires 2027-02-10 → end 2027-02-11T00:00Z; now 2027-01-15 is 27 days before → `expiring` ✔
  - `grace-server`: expires 2027-01-10 → end 01-11; grace 14 → until 01-25; now 01-15 → `grace` ✔
  - `oversize`: `wc -c spec/vectors/oversize.cflic` > 16384 ✔

- [ ] **Step 6: Commit** — `git add -A && git commit -m "Add shared licence test vectors"` (+ Co-Authored-By).

---

### Task 7: SQLite records (`records.mjs`)

**Files:** Create `src/records.mjs`, `test/records.test.mjs`

**Interfaces:**
- Produces: `openRecords(file, { log = console } = {}) → Records`, where `Records` has:
  - `insert({ id, product, status, source, source_ref, payload, kid, file })` (sets `flagged = 0`)
  - `get(id) → row|null`
  - `update(id, fields)` (fields ⊆ `status`, `flagged`, `payload`, `kid`, `file`)
  - `bySourceRef(source, ref) → row|null`
  - `markEvent(eventId) → boolean` (`true` the first time)
  - `audit(licenseId, action, detail)`
  - `auditFor(licenseId) → rows`
  - `transaction(fn) → fn()`
  - `close()`
- Row fields: `id, product, status ('active'|'ended'), flagged (0|1), source ('stripe'|'manual'), source_ref, payload (JSON text), kid, file (.cflic text), created_at, updated_at`.

- [ ] **Step 1: Write the failing test** `test/records.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openRecords } from '../src/records.mjs';

const quiet = { error() {}, warn() {} };
const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfl-db-')), 'records.db');
const row = (id = 'lic_00000000-0000-4000-8000-000000000001') => ({
  id, product: 'desktop', status: 'active', source: 'manual', source_ref: 'PO-1', payload: '{}', kid: 'desktop-2026-10', file: 'x',
});

test('insert, get, update, bySourceRef', () => {
  const r = openRecords(dbFile(), { log: quiet });
  r.insert(row());
  assert.equal(r.get(row().id).status, 'active');
  r.update(row().id, { status: 'ended', flagged: 1 });
  const got = r.get(row().id);
  assert.equal(got.status, 'ended');
  assert.equal(got.flagged, 1);
  assert.equal(r.bySourceRef('manual', 'PO-1').id, row().id);
  assert.equal(r.get('lic_missing'), null);
  r.close();
});

test('constraints reject bad values', () => {
  const r = openRecords(dbFile(), { log: quiet });
  assert.throws(() => r.insert({ ...row(), product: 'cloud' }));
  assert.throws(() => r.update(row().id, { evil: 1 }), /not updatable/);
  r.close();
});

test('markEvent is true once per id', () => {
  const r = openRecords(dbFile(), { log: quiet });
  assert.equal(r.markEvent('evt_1'), true);
  assert.equal(r.markEvent('evt_1'), false);
  r.close();
});

test('transaction rolls back on error and rethrows', () => {
  const r = openRecords(dbFile(), { log: quiet });
  assert.throws(() => r.transaction(() => { r.insert(row()); throw new Error('boom'); }), /boom/);
  assert.equal(r.get(row().id), null);
  r.close();
});

test('audit trail keeps order', () => {
  const r = openRecords(dbFile(), { log: quiet });
  r.insert(row());
  r.audit(row().id, 'issue', 'manual:PO-1');
  r.audit(row().id, 'end', 'refund');
  assert.deepEqual(r.auditFor(row().id).map((a) => a.action), ['issue', 'end']);
  r.close();
});

test('two connections can write the same file (Review Focus 4)', () => {
  const f = dbFile();
  const a = openRecords(f, { log: quiet });
  const b = openRecords(f, { log: quiet });
  a.insert(row('lic_00000000-0000-4000-8000-00000000000a'));
  b.insert(row('lic_00000000-0000-4000-8000-00000000000b'));
  assert.ok(a.get('lic_00000000-0000-4000-8000-00000000000b'));
  a.close(); b.close();
});
```

- [ ] **Step 2: Run it to make sure it fails** — `node --test test/records.test.mjs` → FAIL, module not found.

- [ ] **Step 3: Implement `src/records.mjs`**

```js
// Licence records in SQLite (node:sqlite, built into Node 26). One file, WAL mode, safe for a webhook + CLI.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  product TEXT NOT NULL CHECK (product IN ('desktop','server')),
  status TEXT NOT NULL CHECK (status IN ('active','ended')),
  flagged INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0,1)),
  source TEXT NOT NULL CHECK (source IN ('stripe','manual')),
  source_ref TEXT,
  payload TEXT NOT NULL,
  kid TEXT NOT NULL,
  file TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS licenses_source_ref ON licenses(source, source_ref);
CREATE TABLE IF NOT EXISTS events (event_id TEXT PRIMARY KEY, received_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, at TEXT NOT NULL
);`;

const UPDATABLE = new Set(['status', 'flagged', 'payload', 'kid', 'file']);
const nowIso = () => new Date().toISOString();

export function openRecords(file, { log = console } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const q = {
    insert: db.prepare(`INSERT INTO licenses (id, product, status, flagged, source, source_ref, payload, kid, file, created_at, updated_at)
      VALUES (:id, :product, :status, 0, :source, :source_ref, :payload, :kid, :file, :at, :at)`),
    get: db.prepare('SELECT * FROM licenses WHERE id = ?'),
    bySourceRef: db.prepare('SELECT * FROM licenses WHERE source = ? AND source_ref = ? ORDER BY created_at DESC LIMIT 1'),
    markEvent: db.prepare('INSERT OR IGNORE INTO events (event_id, received_at) VALUES (?, ?)'),
    audit: db.prepare('INSERT INTO audit (license_id, action, detail, at) VALUES (?, ?, ?, ?)'),
    auditFor: db.prepare('SELECT action, detail, at FROM audit WHERE license_id = ? ORDER BY seq'),
  };
  const plain = (r) => (r ? { ...r } : null);

  return {
    insert(rec) {
      q.insert.run({ ...rec, source_ref: rec.source_ref ?? null, at: nowIso() });
    },
    get: (id) => plain(q.get.get(id)),
    bySourceRef: (source, ref) => plain(q.bySourceRef.get(source, ref)),
    update(id, fields) {
      const keys = Object.keys(fields);
      const bad = keys.filter((k) => !UPDATABLE.has(k));
      if (bad.length) throw new Error(`records.update: not updatable: ${bad.join(', ')}`);
      const sets = keys.map((k) => `${k} = :${k}`).join(', ');
      const r = db.prepare(`UPDATE licenses SET ${sets}, updated_at = :at WHERE id = :id`).run({ ...fields, id, at: nowIso() });
      if (r.changes !== 1) throw new Error(`records.update: no licence ${id}`);
    },
    markEvent: (eventId) => q.markEvent.run(eventId, nowIso()).changes === 1,
    audit: (licenseId, action, detail = null) => { q.audit.run(licenseId, action, detail, nowIso()); },
    auditFor: (licenseId) => q.auditFor.all(licenseId).map(plain),
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        log.error(`[records] transaction rolled back: ${err.message}`);
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close: () => db.close(),
  };
}
```

- [ ] **Step 4: Run the tests** — `node --test test/records.test.mjs` → all PASS. If `node:sqlite` emits an "ExperimentalWarning" on Node 26, **stop and report it**: the spec's fallback is `better-sqlite3`, and switching is the owner's call.

- [ ] **Step 5: Commit** — `git add -A && git commit -m "Add SQLite licence records"` (+ Co-Authored-By).

---

### Task 8: Provider-agnostic issuer (`issuer.mjs`)

**Files:** Create `src/issuer.mjs`, `test/issuer.test.mjs`

**Interfaces:**
- Consumes: `PayloadSchema`, `formatIssues` (Task 2), `signPayload` (Task 4), `openRecords` (Task 7), private keys from `loadPrivateKeys` / `generateKeyPair` (Task 3).
- Produces: `createIssuer({ records, keyring, now = () => new Date(), log = console }) → { issue, renew, end }`.
  - `keyring` = `{ desktop?: { kid, ed25519, mldsa65 }, server?: { … } }`
  - `issue(input) → { id, file, payload }`, where `input` is validated by `IssueInput`:
    `{ product, edition = 'pro', licensee, expires = null, grace_days?, on_expiry?, limits?, features?, device_fp?, source: 'stripe'|'manual', source_ref? }`
  - `renew(id, { expires }) → { id, file, payload }`
  - `end(id, { reason }) → row`
  - Phase 3's connectors call exactly these three functions.

- [ ] **Step 1: Write the failing test** `test/issuer.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPair, importPublicBundle } from '../src/keys.mjs';
import { openRecords } from '../src/records.mjs';
import { createIssuer } from '../src/issuer.mjs';
import { verifyLicense } from '../src/verify.mjs';

const quiet = { error() {}, warn() {} };
const dk = generateKeyPair('desktop-2026-10');
const sk = generateKeyPair('server-2026-10');
const keyring = { desktop: { kid: dk.kid, ...dk.private }, server: { kid: sk.kid, ...sk.private } };
const keys = [importPublicBundle(dk.public), importPublicBundle(sk.public)];
let clock = new Date('2026-10-02T12:00:00.123Z');
const setup = () => {
  const records = openRecords(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfl-iss-')), 'r.db'), { log: quiet });
  return { records, issuer: createIssuer({ records, keyring, now: () => clock, log: quiet }) };
};
const desktopInput = { product: 'desktop', licensee: { name: 'Jane Doe', email: 'jane@example.com' }, source: 'stripe', source_ref: 'cs_test_1' };

test('issue signs, records and audits a verifiable licence', () => {
  const { records, issuer } = setup();
  const { id, file, payload } = issuer.issue(desktopInput);
  assert.match(id, /^lic_[0-9a-f-]{36}$/);
  assert.equal(payload.issued, '2026-10-02T12:00:00Z'); // milliseconds dropped
  assert.equal(payload.on_expiry, 'warn');
  const r = verifyLicense(file, { keys, product: 'desktop', log: quiet });
  assert.equal(r.state, 'valid');
  assert.equal(records.get(id).kid, 'desktop-2026-10');
  assert.equal(records.bySourceRef('stripe', 'cs_test_1').id, id);
  assert.deepEqual(records.auditFor(id).map((a) => a.action), ['issue']);
});

test('issue rejects bad input with a readable message', () => {
  const { issuer } = setup();
  assert.throws(() => issuer.issue({ ...desktopInput, licensee: { org: 'X', email: 'a@b' } }), /licensee/);
  assert.throws(() => issuer.issue({ ...desktopInput, source: 'paypal' }), /source/);
});

test('renew keeps the id, moves expires and issued, and refuses to shorten', () => {
  const { records, issuer } = setup();
  const first = issuer.issue({ product: 'server', licensee: { org: 'Acme', email: 'it@acme.example' }, expires: '2026-11-02', limits: { nodes: 8 }, source: 'manual', source_ref: 'PO-9' });
  clock = new Date('2026-11-01T08:00:00Z');
  const next = issuer.renew(first.id, { expires: '2026-12-02' });
  assert.equal(next.id, first.id);
  assert.equal(next.payload.expires, '2026-12-02');
  assert.equal(next.payload.issued, '2026-11-01T08:00:00Z');
  assert.deepEqual(next.payload.limits, { nodes: 8 });
  assert.equal(records.get(first.id).file, next.file);
  assert.throws(() => issuer.renew(first.id, { expires: '2026-11-15' }), /earlier/);
});

test('end is idempotent and blocks renewal', () => {
  const { records, issuer } = setup();
  const { id } = issuer.issue({ product: 'server', licensee: { org: 'Acme', email: 'it@acme.example' }, expires: '2027-01-01', source: 'manual' });
  issuer.end(id, { reason: 'cancelled' });
  issuer.end(id, { reason: 'cancelled again' });
  assert.equal(records.get(id).status, 'ended');
  assert.deepEqual(records.auditFor(id).map((a) => a.action), ['issue', 'end']);
  assert.throws(() => issuer.renew(id, { expires: '2027-06-01' }), /ended/);
  assert.throws(() => issuer.renew('lic_00000000-0000-4000-8000-000000000999', { expires: '2027-06-01' }), /unknown/);
});

test('refuses to sign with another product\'s key or a missing key (Review Focus 5)', () => {
  const records = openRecords(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfl-iss-')), 'r.db'), { log: quiet });
  const crossed = createIssuer({ records, keyring: { server: keyring.desktop }, log: quiet });
  assert.throws(() => crossed.issue({ ...desktopInput, product: 'server', licensee: { org: 'A', email: 'a@b' } }), /desktop-2026-10.*server/);
  assert.throws(() => crossed.issue(desktopInput), /no signing key for desktop/);
});
```

- [ ] **Step 2: Run it to make sure it fails** — `node --test test/issuer.test.mjs` → FAIL, module not found.

- [ ] **Step 3: Implement `src/issuer.mjs`**

```js
// Provider-agnostic issuer: connectors (Stripe, manual/PO) call issue / renew / end. Spec §5, D4.
import crypto from 'node:crypto';
import { z } from 'zod';
import { PayloadSchema, formatIssues } from './payload.mjs';
import { signPayload } from './sign.mjs';

const IssueInput = z.object({
  product: z.enum(['desktop', 'server']),
  edition: z.string().min(1).max(200).default('pro'),
  licensee: z.record(z.string(), z.string()),
  expires: z.string().nullable().default(null),
  grace_days: z.number().optional(),
  on_expiry: z.string().optional(),
  limits: z.record(z.string(), z.number()).optional(),
  features: z.array(z.string()).optional(),
  device_fp: z.string().nullable().optional(),
  source: z.enum(['stripe', 'manual']),
  source_ref: z.string().min(1).max(200).optional(),
});

const stripMillis = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export function createIssuer({ records, keyring, now = () => new Date(), log = console }) {
  const keyFor = (product) => {
    const k = keyring[product];
    if (!k) throw new Error(`no signing key for ${product}`);
    if (!k.kid.startsWith(`${product}-`)) throw new Error(`key ${k.kid} cannot sign ${product} licences`);
    return k;
  };
  const build = (fields) => {
    const r = PayloadSchema.safeParse(fields);
    if (!r.success) throw new Error(`invalid licence: ${formatIssues(r.error)}`);
    return r.data;
  };
  const activeRecord = (id) => {
    const rec = records.get(id);
    if (!rec) throw new Error(`unknown licence ${id}`);
    return rec;
  };

  return {
    issue(input) {
      const parsed = IssueInput.safeParse(input);
      if (!parsed.success) throw new Error(`invalid issue request: ${formatIssues(parsed.error)}`);
      const { source, source_ref, ...rest } = parsed.data;
      const key = keyFor(rest.product);
      const payload = build({ v: 1, id: `lic_${crypto.randomUUID()}`, issued: stripMillis(now()), ...rest });
      const file = signPayload(payload, key);
      records.transaction(() => {
        records.insert({ id: payload.id, product: payload.product, status: 'active', source, source_ref, payload: JSON.stringify(payload), kid: key.kid, file });
        records.audit(payload.id, 'issue', `${source}:${source_ref ?? '-'}`);
      });
      log.info?.(`[issuer] issued ${payload.id} (${payload.product}) via ${source}`);
      return { id: payload.id, file, payload };
    },

    renew(id, { expires }) {
      const rec = activeRecord(id);
      if (rec.status === 'ended') throw new Error(`licence ${id} has ended; it cannot be renewed`);
      const old = JSON.parse(rec.payload);
      if (old.expires !== null && expires < old.expires) throw new Error(`renewal expires ${expires} is earlier than current ${old.expires}`);
      const key = keyFor(old.product);
      const payload = build({ ...old, issued: stripMillis(now()), expires });
      const file = signPayload(payload, key);
      records.transaction(() => {
        records.update(id, { payload: JSON.stringify(payload), kid: key.kid, file });
        records.audit(id, 'renew', `expires ${expires}`);
      });
      return { id, file, payload };
    },

    end(id, { reason }) {
      const rec = activeRecord(id);
      if (rec.status === 'ended') {
        log.warn(`[issuer] ${id} already ended; ignoring`);
        return rec;
      }
      records.transaction(() => {
        records.update(id, { status: 'ended' });
        records.audit(id, 'end', reason);
      });
      return records.get(id);
    },
  };
}
```

- [ ] **Step 4: Run the tests** — `node --test test/issuer.test.mjs` → all PASS; then `npm test` → all PASS.

- [ ] **Step 5: Commit** — `git add -A && git commit -m "Add provider-agnostic issuer"` (+ Co-Authored-By).

---

### Task 9: Move the legacy licensing code into `legacy/`

**Files:**
- Create (by copy): `~/coficube-licensing/legacy/licensing/{issue.mjs,keypair.mjs,license.mjs,license.test.mjs,pubkey.pem}`, `legacy/licensing/verify-legacy.mjs` (copy of cofiswarmdev `ccc_scripts/bin/license.mjs`), `legacy/licensing-server/*` (all tracked files), `legacy/README.md`
- Move (untracked secrets): `~/cofiswarmdev/licensing/keys/privkey.pem` → `legacy/licensing/keys/privkey.pem`; `~/cofiswarmdev/licensing-server/data/licenses.json` → `legacy/licensing-server/data/licenses.json`

- [ ] **Step 1: Copy tracked files and the shared verifier**

```bash
cd ~/coficube-licensing && mkdir -p legacy
(cd ~/cofiswarmdev && git archive HEAD licensing licensing-server) | tar -x -C legacy
cp ~/cofiswarmdev/ccc_scripts/bin/license.mjs legacy/licensing/verify-legacy.mjs
```

- [ ] **Step 2: Repoint the imports** that crossed into cofiswarmdev

```bash
perl -pi -e "s#from '\.\./ccc_scripts/bin/license\.mjs'#from './verify-legacy.mjs'#" legacy/licensing/license.mjs legacy/licensing/issue.mjs
perl -pi -e "s#from '\.\./ccc_scripts/bin/license\.mjs'#from '../licensing/verify-legacy.mjs'#" legacy/licensing-server/smoke.mjs
grep -rn "ccc_scripts" legacy && echo "STILL CROSSES REPOS" || echo "imports self-contained"
```
Expected: `imports self-contained`.

- [ ] **Step 3: Move the untracked secrets and data** (they are gitignored in both repos)

```bash
mkdir -p legacy/licensing/keys legacy/licensing-server/data
[ -f ~/cofiswarmdev/licensing/keys/privkey.pem ] && mv ~/cofiswarmdev/licensing/keys/privkey.pem legacy/licensing/keys/ && chmod 600 legacy/licensing/keys/privkey.pem
[ -f ~/cofiswarmdev/licensing-server/data/licenses.json ] && mv ~/cofiswarmdev/licensing-server/data/licenses.json legacy/licensing-server/data/
git status --short legacy | grep -E 'keys/|data/' && echo "SECRET WOULD BE COMMITTED — fix .gitignore" || echo "secrets ignored"
```
Expected: `secrets ignored`.

- [ ] **Step 4: Write `legacy/README.md`**

```markdown
# legacy/ — pre-PQ licensing (Ed25519 tokens + Stripe server)

Moved from cofiswarmdev on 2026-10-02 (last cofiswarmdev commit touching it: see `git log` there).
Kept only until Phase 3 replaces it with the new connectors on top of `src/issuer.mjs`. Do not extend it.

- `licensing/`: old token signing/verify (`verify-legacy.mjs` was cofiswarmdev `ccc_scripts/bin/license.mjs`)
- `licensing-server/`: old Express + Stripe backend (`npm install` inside it first)
```

- [ ] **Step 5: Prove the legacy code still works**

```bash
cd legacy/licensing-server && npm install --no-audit --no-fund && cd ../..
node --test legacy/licensing/license.test.mjs                           # expect: pass 8, fail 0
(cd legacy/licensing-server && STRIPE_SECRET_KEY=sk_test_dummy LICENSING_NO_LISTEN=1 node smoke.mjs)   # expect: [smoke] OK …
```
The smoke test writes into `legacy/licensing-server/data/licenses.json`. Before running it, back the file up (`cp -p … /tmp/…`) and restore it afterwards, then compare with `cmp`.

- [ ] **Step 6: Make sure `npm test` at the root does not pick up legacy tests** — `npm test` → the same count as before Task 9 (the glob is `test/*.test.mjs`).

- [ ] **Step 7: Commit** — `git add -A && git commit -m "Move legacy Ed25519 licensing code from cofiswarmdev"` (+ Co-Authored-By). Then `git show --stat HEAD | grep -E 'privkey|licenses.json' && echo LEAK || echo clean` → `clean`.

---

### Task 10: Remove `licensing/` and `licensing-server/` from cofiswarmdev

**Files (cofiswarmdev):**
- Delete: `licensing/`, `licensing-server/`
- Modify: `.gitignore` (drop `licensing/keys/`), `CLAUDE.md` (lines ~14–15, ~42, licensing section ~108–126), `README.md` (~582), `ccc_test/README.md` (licensing test line), `ccc_scripts/bin/license.mjs` (header comment only)

- [ ] **Step 1: Confirm Task 9 moved the secrets and nothing else is left untracked**

```bash
cd ~/cofiswarmdev && git status --short --ignored licensing licensing-server
```
Expected: only `node_modules/` (ignored) and nothing under `keys/` or `data/`. If a key or data file is still listed, **stop**: do Task 9 Step 3 first.

- [ ] **Step 2: Delete**

```bash
git rm -r -q licensing licensing-server && rm -rf licensing licensing-server
perl -ni -e 'print unless m#^licensing/keys/$#' .gitignore
```

- [ ] **Step 3: Update the docs**

`CLAUDE.md`:
- Lines 14–15: replace "Treat `legal/`, `licensing/`, and `licensing-server/` as production code." with "Treat `legal/` as production code. Licence issuing lives in the separate repo `~/coficube-licensing`."
- Layout block: delete the line `licensing/ legal/ licensing-server/   license issue + verify + activation server` and add `legal/              licence terms (Desktop)`.
- "Licensing — enforcement removed" section: replace the paragraph starting "The signing/verification tooling is still present" (through "`licensing-server/smoke.mjs`.") with:
  "`ccc_scripts/bin/license.mjs` is the old Ed25519 verify helper and is replaced in Phase 2 of
  `docs/superpowers/specs/2026-10-02-pq-licensing-design.md`. Signing, keys, the Stripe server and the
  shared test vectors live in `~/coficube-licensing`; never copy private keys into this repo."

`README.md` ~582: replace "verification tooling (`licensing/`, `licensing-server/`) is still present and" with "issuing tooling now lives in the separate `coficube-licensing` repo and" (read the surrounding sentence and keep it grammatical).

`ccc_test/README.md`: change "`licensing`\n(`node --test licensing/*.test.mjs`), C++" to "C++".

`ccc_scripts/bin/license.mjs` lines 1–3: replace the header with
```js
// Old Ed25519 verify-only helper (no signing). Replaced by license/ in PQ licensing Phase 2.
// Signing lives in the separate coficube-licensing repo.
```

- [ ] **Step 4: Verify nothing still points at the removed directories**

```bash
git grep -n -I -E '(^|[^a-z_/-])licensing(-server)?/' -- ':!docs/**' || echo "no references"
CI=true npx craco test --watchAll=false 2>&1 | grep -E '^Tests:'
node --test ccc_test/launcher/*.test.mjs 2>&1 | grep -E '^ℹ (pass|fail)'
npm pack --dry-run --ignore-scripts --json 2>/dev/null | node -e "const f=JSON.parse(require('fs').readFileSync(0))[0].files.map(x=>x.path);console.log(f.some(p=>p.startsWith('licensing'))?'LEAK':'package clean')"
```
Expected: `no references` (docs history excepted), UI tests all pass, launcher 3 pass, `package clean`.

- [ ] **Step 5: Commit** — stage only these paths (the owner may have uncommitted UI work; never use `git add -A` here). The deletions are already staged by `git rm`:
```bash
git add .gitignore CLAUDE.md README.md ccc_test/README.md ccc_scripts/bin/license.mjs
git commit -m "Move licence issuing to the coficube-licensing repo"   # + Co-Authored-By line
```

---

## Done when

- `cd ~/coficube-licensing && npm test` passes (format, payload, keys, verify, status, 27 vectors + coverage, records, issuer).
- Legacy tests (8) and smoke still pass inside `legacy/`.
- cofiswarmdev has no `licensing/` or `licensing-server/`, its UI and launcher tests pass, and the npm package contains no licensing files.
- No private key or licence data is committed in either repo.
