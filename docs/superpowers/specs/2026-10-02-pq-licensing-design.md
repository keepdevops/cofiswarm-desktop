# Post-quantum offline licensing — design

**Date:** 2026-10-02 · **Status:** approved in brainstorming, pending written-spec review
**Products:** Cofiswarm Desktop (this repo) · Cofiswarm Server (Go lineage, `~/cofiswarm/repos`)

## 1. Goal

Sell Cofiswarm Desktop and Cofiswarm Server over the internet to customers whose machines may be
**air-gapped**, and give each customer a licence that:

- verifies **fully offline**, with no call home;
- stays unforgeable against a quantum-capable attacker (**hybrid Ed25519 + ML-DSA-65**, both must verify);
- works as long-lived, readable **proof of entitlement** for compliance and procurement buyers;
- carries the **subscription period** for Server, so subscription state reaches an offline site;
- does not depend on Stripe; the payment provider can be swapped.

**Customer mix:** both regulated/government and individual/small-team buyers. Design for compliance
first, with machine locking and stricter expiry available per licence.

**Non-goals:** stopping a determined pirate (the product is readable JavaScript and Go, so any check can
be patched out); enforcing limits in v1; revoking a copy that is already offline.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | One licence format for both products, hybrid **Ed25519 + ML-DSA-65**; **both** signatures must verify |
| D2 | **Verify and report.** Startup is never blocked, except `on_expiry: stop` after expiry plus grace |
| D3 | The expiry rule is **in the signed licence** (`on_expiry`, `grace_days`) and chosen per licence at issue time; default **`warn`** |
| D4 | The issuer is independent of the payment provider; **connectors** translate provider events. v1 has a Stripe connector and a manual/purchase-order connector |
| D5 | Industry-default tie: Desktop is **per person**, Server **per organisation**; `limits` are **reported, not enforced**; an optional `device_fp` is used for special deals only |
| D6 | **Approach A shaped for C:** custom JSON format checked with built-in crypto, using JOSE/COSE draft naming (`alg`, `kid`, composite "all must verify") so a later COSE v2 is a re-encoding, not a redesign |
| D7 | The sales side moves to its own repo, **`coficube-licensing`** (company-named, not `cofiswarm-*`) |
| D8 | Renewal delivery is **(d)**: the customer uploads their current licence to a "Get my latest licence" page; Stripe invoice emails carry the link in a fixed footer. No email provider in v1 |
| D9 | Runtimes: the licensing service runs on **Node 26**; Desktop over npm requires **Node 24 or later** (OpenSSL 3.5+) and is tested on 24 and 26; the tarball will bundle Node 26 (separate task) |
| D10 | **One key pair per product** (`desktop-*`, `server-*`), each pair holding an Ed25519 key and an ML-DSA-65 key |

## 3. Architecture

```
            ┌──────────────── coficube-licensing (online, your server) ────────────────┐
 Stripe ──▶ │ connectors/stripe  ─┐                                                      │
 PO/manual ▶│ connectors/manual  ─┼─▶ issuer: issue · renew · end ─▶ sign (D1) ─▶ .cflic │
            │ renew page (D8)    ─┘        provider-agnostic          per-product keys    │
            │ records: SQLite (node:sqlite; fallback better-sqlite3)                     │
            └───────────────────────────────────────────────────────────────────────────┘
                        │ file carried in by hand
                        ▼
   Cofiswarm Desktop: Node verifier (§6)          Cofiswarm Server: Go verifier (separate project)
                        └──────── shared contract: this spec + spec/vectors/ (no shared code) ────────┘
```

The two products share **only** the format spec and the test vectors, by copy. No code is imported
across products or from the licensing repo.

## 4. Licence file format

File `<id>.cflic`, UTF-8 JSON, about 5 KB:

```json
{
  "format": "cofiswarm-license/1",
  "payload": "{\"v\":1,\"id\":\"lic_…\",\"product\":\"server\",…}",
  "signatures": [
    { "alg": "Ed25519",   "kid": "server-2026-10", "sig": "<base64url>" },
    { "alg": "ML-DSA-65", "kid": "server-2026-10", "sig": "<base64url>" }
  ]
}
```

- `payload` is a **JSON string**. Signatures cover its exact UTF-8 bytes, so no canonicalisation is needed.
- Signed message: `"cofiswarm-license/1\n" + payload` (domain separation).
- Signature encoding: base64url without padding. Ed25519 = 64 bytes; ML-DSA-65 = 3309 bytes.

### 4.1 Payload fields (v1)

| Field | Type | Rule |
|---|---|---|
| `v` | int | must be `1` |
| `id` | string | required; `lic_<uuid>`; stable across renewals |
| `product` | `"desktop"` \| `"server"` | required; must equal the checking product |
| `edition` | string | required (e.g. `pro`) |
| `licensee` | object | required; Desktop `{name, email}`, Server `{org, email}` |
| `issued` | ISO-8601 date | required; when two files share an `id`, the later `issued` wins |
| `expires` | ISO-8601 date \| `null` | `null` = perpetual (normal for Desktop) |
| `grace_days` | int ≥ 0 | default 14 |
| `on_expiry` | `"warn"` \| `"degrade"` \| `"stop"` | default `warn`; an unknown value is treated as `warn` and logged |
| `limits` | object | optional `{seats}` / `{nodes}`; **reported only** in v1 |
| `features` | string[] | may be empty (e.g. copied from Stripe Entitlements) |
| `device_fp` | string \| `null` | if non-null, must match the local fingerprint |

Unknown payload fields are ignored, for forward compatibility.

### 4.2 Verification algorithm (normative — Node and Go must agree on every vector)

1. The file must be ≤ 16 KB and valid JSON, with `format === "cofiswarm-license/1"`; otherwise `invalid:format`.
2. For **each** of `Ed25519` and `ML-DSA-65`: a signature entry with that `alg` must exist, and its `kid`
   must be built into this product. Its signature must verify over the signed message with that kid's key.
   Any missing, unknown or failing signature → `invalid:signature` (and which one, for the log).
   There is no "one of two is enough".
3. Parse `payload`, check the required fields and types → `invalid:payload`; `product` mismatch → `invalid:product`;
   `device_fp` mismatch → `invalid:device`.
4. State, from `now`, `expires` and `grace_days`:
   `valid` · `expiring` (≤ 30 days to `expires`) · `grace` (past `expires`, within grace) · `expired`.
   A file that can't be found at all → `missing`.
5. Only on `expired` does `on_expiry` apply: `warn` → run with a banner; `stop` → refuse to start;
   `degrade` → product-defined (Desktop v1: same as `warn`, logged).

The result is `{ state, reason?, claims? }`.

## 5. Issuance flows (`coficube-licensing`)

**Stripe, Desktop:** Checkout `mode: payment`. Handle `checkout.session.completed` **and**
`checkout.session.async_payment_succeeded`, and issue only when `payment_status !== 'unpaid'`. Issue with
`expires: null`. The post-purchase page offers the `.cflic` download.

**Stripe, Server:** Checkout `mode: subscription`, the same payment check. `expires` = the end of the paid period.
- `invoice.paid` → renew: same `id`, new `issued` and `expires`. The subscription ID comes from the invoice's
  `parent.subscription_details` on the pinned API version (the old `invoice.subscription` is not used).
- `invoice.payment_failed` → the licence is unchanged; Stripe's retries handle it, and the licence expires
  naturally if no renewal comes.
- `customer.subscription.deleted` → the record is marked ended; no more files are issued.
- `charge.refunded`, `charge.dispute.created` → the record is flagged for audit; an offline copy can't be revoked.
- Every Stripe event ID is recorded; a duplicate delivery does nothing.

**Manual / PO connector (staff command line):**
`coficube-licensing issue|renew|end --product … --org|--name … --email … [--expires …] [--nodes|--seats …]
[--on-expiry …] [--po …] [--device-file request.json]` → writes `.cflic` locally and records it.

**Renew page (D8):** `POST /renew` with the current `.cflic` (≤ 16 KB, rate-limited). The service verifies it
(retired kids are accepted for identity) and looks up the record by `id`. If active, it returns the newest file,
re-signed with the current kid if needed. If ended, it says so.

**Machine lock (optional):** `cofiswarm-desktop license request` writes `{product, device_fp}`, which is fed to
`--device-file`. Manual only in v1.

**Stripe settings:** restricted key (`rk_`); webhook signatures verified; `integration_identifier` set on Checkout
Sessions; a separate Stripe sandbox for development and CI. **Tax:** `automatic_tax` collects nothing until a tax
registration is active in the Dashboard. Confirm registrations before launch.

## 6. Desktop verifier (this repo)

**Licence location**, first match wins: `--license <path>`, then `MATRIX_LICENSE`, then `~/.matrix/license.cflic`.

**Commands** (these replace the no-op `activate` command):

| Command | Behaviour |
|---|---|
| `cofiswarm-desktop license install <file>` | Verify, then copy into place; reject with the reason and leave the current licence untouched |
| `cofiswarm-desktop license show` | Print state, licensee, edition, expiry, limits; non-zero exit when invalid |
| `cofiswarm-desktop license request` | Write the fingerprint request file |

**Startup:** check the licence and log one line, e.g. `[cofiswarm-desktop] license: valid — Pro, Jane Doe, perpetual`.
Startup is blocked only under §4.2 step 5 `stop`. The verifier tests for ML-DSA support at runtime and fails
with a clear message if it is missing (instead of checking the Node version).

**UI:** the launcher's UI server serves `GET /license.json` (the result object without the raw signatures). A
dismissible **LicenseBanner** shows for `expiring`, `grace`, `expired`, `invalid` and `missing` ("No licence
installed"), and nothing for `valid`. Under `brewctl` in development there is no `/license.json`, so no banner.

**Modules** (each ≤ 300 LOC):

| File | Responsibility |
|---|---|
| `ccc_scripts/bin/license/verify.mjs` | format and dual-signature check (§4.2 steps 1–3) |
| `ccc_scripts/bin/license/status.mjs` | dates, grace, `on_expiry` → state (step 4–5) |
| `ccc_scripts/bin/license/keys.mjs` | production `desktop-*` kid → public keys only |
| `ccc_scripts/bin/license/cli.mjs` | `install` / `show` / `request` |
| `ccc_scripts/bin/cofiswarm-desktop.mjs` | wiring only |
| `ccc_ui/src/components/LicenseBanner.js` (mounted once in `App.js`) | banner, fetches `/license.json` once |

Removed: `ccc_scripts/bin/license.mjs`, `ccc_scripts/bin/pubkey.pem`, `~/.matrix/license.key` support.
`stage-dist.sh` copies `license/`. Install-script wording ("activate your license") is replaced.

## 7. Keys

- `coficube-licensing keygen --kid desktop-2026-10` → Ed25519 + ML-DSA-65 private keys (PKCS#8 PEM, mode 0600)
  and a public-key bundle to embed in the product.
- v1 custody: the licensing server's platform secret store. A cloud KMS with ML-DSA support is a later option
  (availability to be checked).
- Each product accepts up to two kids at once. Desktop perpetual licences keep their kid built in indefinitely,
  unless it is compromised. On compromise: release without that kid, and customers re-fetch a re-signed file
  through `/renew`.
- Test vectors are signed with `test-*` keys that **no product build accepts**; tests supply them explicitly.

## 8. Error handling and security

- Every failure path logs its reason; an invalid licence is reported, never silently ignored (global rule).
- Zod schemas on all external input: Stripe event payloads, uploaded licence files, command-line arguments.
- `/renew` is size-capped and rate-limited. Licences hold only name, email or org, and never payment data.
- Webhook signature checking is kept as it is today.

## 9. Testing

- **Vectors:** `spec/vectors/*.cflic` + `expected.json` covering: valid desktop and server; each signature
  tampered; each signature missing; unknown kid; test kid on a production key set; wrong product; expiring;
  grace; expired with each `on_expiry`; unknown `on_expiry`; device mismatch; oversize; bad JSON; bad payload types.
- **Desktop:** `node:test` for verify, status and CLI; the launcher layout test extended so the tarball layout
  imports `license/`; Jest for LicenseBanner; CI on Node 24 and 26.
- **Licensing service:** connector tests from recorded Stripe event fixtures (duplicates, `payment_status` gating,
  renewal, invoice `parent` field), `/renew` tests, keygen and issuer round-trip against the vectors, and a
  manual end-to-end run in a dedicated Stripe sandbox with `stripe trigger`.

## 10. Delivery phases

1. **Create `coficube-licensing`:** move `licensing/` and `licensing-server/` out of this repo; spec,
   vectors, issuer, keygen, SQLite records (first confirm node:sqlite is stable on Node 26, else better-sqlite3).
2. **Desktop verifier (this repo):** §6, plus removing the old licence code and fixing the install-script wording.
3. **Connectors:** Stripe rework (§5), manual/PO command line, `/renew`.

**Separate tasks (not this spec):** Go verifier for Cofiswarm Server (Go repos, built against the vectors);
bundling Node 26 in the release tarball; updating `LICENSE.md`/`legal/` wording for licence files (draft
by Claude, **review by the owner or a lawyer**).

**Out of v1:** enforcing limits; Desktop `degrade`; COSE encoding (v2); email delivery.
