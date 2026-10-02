// Stripe-driven license backend: checkout → webhook (issue/extend/revoke) →
// download → activate → validate. Run with TEST keys for development.
// Imports the SECRET private key + the signer from the repo's licensing/.
import express from 'express';
import Stripe from 'stripe';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signLicense } from '../licensing/license.mjs';
import { Store } from './store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const {
  STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET,
  PRICE_DESKTOP,
  PRICE_SERVER,
  LICENSE_PRIVATE_KEY_PATH = path.join(here, '..', 'licensing', 'keys', 'privkey.pem'),
  DIST_DIR = path.join(here, '..', 'dist'),
  PUBLIC_URL = 'http://localhost:8787',
  PORT = '8787',
  SERVER_LICENSE_DAYS = '30',
  STRIPE_TAX,
} = process.env;

if (!STRIPE_SECRET_KEY) { console.error('[licensing-server] set STRIPE_SECRET_KEY (see .env.example)'); process.exit(1); }
const stripe = new Stripe(STRIPE_SECRET_KEY);
const PRIVATE_KEY = fs.readFileSync(LICENSE_PRIVATE_KEY_PATH, 'utf8');
const store = new Store(path.join(here, 'data', 'licenses.json'));

const claimsOf = (l) => ({
  id: l.id, email: l.email, type: l.type, edition: l.edition,
  issued: l.issued, expires: l.expires, device_fp: l.device_fp, seats: l.seats,
});

function issueLicense({ type, email, session_id, customer, subscription, periodEndSec }) {
  const id = `lic_${crypto.randomUUID()}`;
  const expires = type === 'server'
    ? new Date((periodEndSec ? periodEndSec * 1000 : Date.now() + Number(SERVER_LICENSE_DAYS) * 86400000)).toISOString()
    : null;
  const lic = {
    id, email, type, edition: 'pro',
    issued: new Date().toISOString(), expires,
    device_fp: null, seats: type === 'server' ? 1 : null,
    session_id, stripe_customer: customer || null, stripe_subscription: subscription || null,
    devices: [], revoked: false, token: null,
  };
  lic.token = signLicense(claimsOf(lic), PRIVATE_KEY);
  return store.put(lic);
}

const app = express();
app.get('/health', (_req, res) => res.json({ ok: true }));

// 1) Checkout — desktop = one-time, server = subscription.
app.post('/checkout', express.json(), async (req, res) => {
  const product = req.body?.product;
  const price = product === 'server' ? PRICE_SERVER : product === 'desktop' ? PRICE_DESKTOP : null;
  if (!price) return res.status(400).json({ error: 'product must be "desktop" or "server"' });
  try {
    const session = await stripe.checkout.sessions.create({
      mode: product === 'server' ? 'subscription' : 'payment',
      line_items: [{ price, quantity: 1 }],
      customer_email: req.body?.email,
      automatic_tax: { enabled: !!STRIPE_TAX },
      success_url: `${PUBLIC_URL}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${PUBLIC_URL}/cancel`,
      metadata: { product },
    });
    res.json({ url: session.url });
  } catch (err) {
    console.error('[checkout]', err.message);
    res.status(502).json({ error: 'checkout failed' });
  }
});

// 2) Webhook — raw body + signature verify.
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  try {
    const obj = event.data.object;
    if (event.type === 'checkout.session.completed') {
      const product = obj.metadata?.product || (obj.mode === 'subscription' ? 'server' : 'desktop');
      if (!store.bySession(obj.id)) {
        issueLicense({
          type: product, email: obj.customer_details?.email || obj.customer_email,
          session_id: obj.id, customer: obj.customer, subscription: obj.subscription,
        });
      }
    } else if (event.type === 'invoice.paid') {
      const lic = obj.subscription && store.bySubscription(obj.subscription);
      if (lic && lic.type === 'server') {
        const periodEnd = obj.lines?.data?.[0]?.period?.end;
        lic.expires = new Date(periodEnd ? periodEnd * 1000 : Date.now() + Number(SERVER_LICENSE_DAYS) * 86400000).toISOString();
        lic.revoked = false;
        lic.token = signLicense(claimsOf(lic), PRIVATE_KEY);
        store.put(lic);
      }
    } else if (event.type === 'customer.subscription.deleted' || event.type === 'invoice.payment_failed') {
      const sub = obj.subscription || obj.id;
      const lic = store.bySubscription(sub);
      if (lic) { lic.revoked = true; store.put(lic); }
    }
    res.json({ received: true });
  } catch (err) {
    console.error('[webhook]', err);
    res.status(500).end();
  }
});

// 3) Key retrieval (success page polls this once the webhook has run).
app.get('/key', (req, res) => {
  const lic = store.bySession(req.query.session_id);
  if (!lic) return res.status(404).json({ error: 'not ready — webhook pending' });
  res.json({ key: lic.token, type: lic.type, download: `${PUBLIC_URL}/download?session_id=${lic.session_id}` });
});

app.get('/success', (req, res) => {
  res.type('html').send(`<!doctype html><meta charset=utf8><h2>Thank you — your license</h2>
<p>Key (run <code>matrix activate &lt;key&gt;</code>):</p><pre id=k>loading…</pre>
<p><a id=d href="#">Download</a></p>
<script>
// Poll /key: the webhook that issues it may not have landed the instant we redirect.
(async function poll(){
  const sid=new URLSearchParams(location.search).get('session_id');
  for(let i=0;i<20;i++){
    try{
      const d=await fetch('/key?session_id='+sid).then(r=>r.json());
      if(d.key){k.textContent=d.key;if(d.download)document.getElementById('d').href=d.download;return;}
    }catch(e){console.error('key fetch failed',e);}
    await new Promise(r=>setTimeout(r,1000));
  }
  k.textContent='Key not ready yet — please refresh this page.';
})();
</script>`);
});

// 4) Gated download of the platform tarball.
app.get('/download', (req, res) => {
  const lic = store.bySession(req.query.session_id) || store.get(req.query.id);
  if (!lic || lic.revoked) return res.status(403).send('no valid license');
  const plat = req.query.platform || `${process.platform}-${process.arch}`;
  const tar = path.join(DIST_DIR, `cofiswarm-desktop-${plat}.tar.gz`);
  if (!fs.existsSync(tar)) return res.status(404).send('build artifact not found');
  res.download(tar);
});

// 5) Desktop device binding (one device per license).
app.post('/activate', express.json(), (req, res) => {
  const { id, fingerprint } = req.body || {};
  const lic = store.get(id);
  if (!lic || lic.revoked) return res.status(403).json({ error: 'invalid license' });
  if (lic.type !== 'desktop') return res.status(400).json({ error: 'activation is for desktop licenses' });
  if (!fingerprint) return res.status(400).json({ error: 'fingerprint required' });
  if (!lic.devices.includes(fingerprint)) {
    if (lic.devices.length >= 1) return res.status(409).json({ error: 'license already activated on another device' });
    lic.devices.push(fingerprint);
  }
  lic.device_fp = fingerprint;
  lic.token = signLicense(claimsOf(lic), PRIVATE_KEY);
  store.put(lic);
  res.json({ key: lic.token });
});

// 6) Server-license heartbeat.
app.post('/validate', express.json(), (req, res) => {
  const lic = store.get(req.body?.id);
  if (!lic) return res.json({ status: 'unknown' });
  if (lic.revoked) return res.json({ status: 'revoked' });
  if (lic.expires && new Date() > new Date(lic.expires)) return res.json({ status: 'expired', expires: lic.expires });
  res.json({ status: 'active', expires: lic.expires });
});

if (!process.env.LICENSING_NO_LISTEN) {
  app.listen(Number(PORT), () => console.log(`[licensing-server] listening on http://localhost:${PORT}`));
}

export { app, issueLicense, store, claimsOf };
