// Entry point for the Stripe-driven licence backend: checkout → webhook
// (issue/extend/revoke) → download → activate → validate. Run with TEST keys.
//
// The only file that reads the environment, the private key and the store path.
// It builds each layer and wires them:
//   data          store.mjs (licenses.json), artifacts.mjs (release tarballs)
//   compute       licenses.mjs (licence lifecycle, signing)
//   presentation  app.mjs (HTTP routes), success_page.mjs
import Stripe from 'stripe';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.mjs';
import { Artifacts } from './artifacts.mjs';
import { makeLicensing } from './licenses.mjs';
import { createApp } from './app.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const {
  STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET,
  PRICE_DESKTOP,
  PRICE_SERVER,
  LICENSE_PRIVATE_KEY_PATH = path.join(here, '..', 'licensing', 'keys', 'privkey.pem'),
  LICENSE_STORE_PATH = path.join(here, 'data', 'licenses.json'),
  DIST_DIR = path.join(here, '..', 'dist'),
  PUBLIC_URL = 'http://localhost:8787',
  PORT = '8787',
  SERVER_LICENSE_DAYS = '30',
  STRIPE_TAX,
} = process.env;

if (!STRIPE_SECRET_KEY) {
  console.error('[licensing-server] set STRIPE_SECRET_KEY (see .env.example)');
  process.exit(1);
}

let privateKey;
try {
  privateKey = fs.readFileSync(LICENSE_PRIVATE_KEY_PATH, 'utf8');
} catch (err) {
  console.error(`[licensing-server] cannot read the signing key ${LICENSE_PRIVATE_KEY_PATH}:`, err.message);
  process.exit(1);
}

const licensing = makeLicensing({
  store: new Store(LICENSE_STORE_PATH), privateKey, serverDays: SERVER_LICENSE_DAYS,
});
const app = createApp({
  licensing,
  artifacts: new Artifacts(DIST_DIR),
  stripe: new Stripe(STRIPE_SECRET_KEY),
  config: {
    priceDesktop: PRICE_DESKTOP, priceServer: PRICE_SERVER, webhookSecret: STRIPE_WEBHOOK_SECRET,
    publicUrl: PUBLIC_URL, stripeTax: !!STRIPE_TAX,
  },
});

app.listen(Number(PORT), () => console.log(`[licensing-server] listening on http://localhost:${PORT}`));
