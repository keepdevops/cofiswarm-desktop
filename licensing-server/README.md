# Matrix Licensing Server

Stripe-driven backend that sells the executable and issues signed license keys.
**Private/internal — never ship this or the signing private key to customers.**

## Endpoints
| Method | Path | Purpose |
|---|---|---|
| POST | `/checkout` `{product:"desktop"\|"server", email?}` | Create a Stripe Checkout session → `{url}` |
| POST | `/webhook` | Stripe events: issue key on payment, extend on renewal, revoke on cancel/non-payment |
| GET | `/key?session_id=…` | Fetch the issued key for a completed session (the success page polls this) |
| GET | `/success` | Minimal post-purchase page showing the key + download link |
| GET | `/download?session_id=…[&platform=…]` | Gated download of `cofiswarm-desktop-<platform>.tar.gz` |
| POST | `/activate` `{id, fingerprint}` | Desktop device binding (one device/license) → re-signed key |
| POST | `/validate` `{id}` | Server-license heartbeat → `active`/`expired`/`revoked`/`unknown` |

## Setup
```bash
cd licensing-server
npm install
cp .env.example .env          # fill in Stripe TEST keys + Price IDs
# ensure the signing key exists (run once, at repo root):
#   node licensing/keypair.mjs
npm start                     # http://localhost:8787
```

In the Stripe Dashboard (test mode): create two Products/Prices — a **one-time**
price (desktop) and a **recurring/subscription** price (server) — and put their IDs
in `.env`. Add a webhook endpoint pointing at `https://<your-host>/webhook` for
events `checkout.session.completed`, `invoice.paid`,
`customer.subscription.deleted`, `invoice.payment_failed`; copy its signing secret
into `STRIPE_WEBHOOK_SECRET`.

## Local test with the Stripe CLI
```bash
stripe listen --forward-to localhost:8787/webhook     # prints a whsec_… → put in .env
# in another shell:
curl -s localhost:8787/checkout -H 'content-type: application/json' \
  -d '{"product":"desktop","email":"buyer@example.com"}'   # → {url}; open it, pay with 4242 4242 4242 4242
# the success page shows the key; then in the app:  matrix activate <key>
```

## Build the download artifact
`bash scripts/build-dist.sh --release-tarball` (repo root) produces
`dist/cofiswarm-desktop-<platform>.tar.gz` that `/download` serves.

## Deploy
Deploy this directory **together with the repo's `licensing/` and `ccc_scripts/bin/license.mjs`**
(the server imports `../licensing/license.mjs`, which imports `../ccc_scripts/bin/license.mjs`),
plus the `licensing/keys/privkey.pem` secret provided via `LICENSE_PRIVATE_KEY_PATH`
(e.g. a mounted secret). Works on any Node host (Fly/Render/VPS); for serverless,
vendor those files into the function. Put `STRIPE_*`, `PRICE_*`, and the private key
in the platform's secret store — never in the image or repo.
