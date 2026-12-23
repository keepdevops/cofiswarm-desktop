// Presentation layer: the HTTP routes. Standalone: it takes the licensing logic,
// the artifact lookup and a Stripe client, and never reads a file, a key or the
// environment itself. server.mjs builds the real ones; tests pass fakes.
import express from 'express';
import { successPage } from './success_page.mjs';
import { makeLimiter } from './rate_limit.mjs';

const ACTIVATE_ERRORS = {
  invalid: [403, 'invalid license'],
  not_desktop: [400, 'activation is for desktop licenses'],
  no_fingerprint: [400, 'fingerprint required'],
  other_device: [409, 'license already activated on another device'],
};

/**
 * @param {{ licensing: ReturnType<import('./licenses.mjs').makeLicensing>,
 *           artifacts: import('./artifacts.mjs').Artifacts,
 *           stripe: { checkout: { sessions: { create } }, webhooks: { constructEvent } },
 *           config: { priceDesktop?: string, priceServer?: string, webhookSecret?: string,
 *                     publicUrl: string, stripeTax?: boolean,
 *                     rateLimit?: { windowMs?: number, max?: number } } }} deps
 */
export function createApp({ licensing, artifacts, stripe, config }) {
  for (const [name, dep] of Object.entries({ licensing, artifacts, stripe, config })) {
    if (!dep) throw new Error(`createApp: ${name} is required`);
  }
  const { publicUrl } = config;
  const app = express();
  // Every route that looks up a licence, touches Stripe or reads a file is capped per IP.
  // /health and /webhook are not: Stripe retries webhooks and must never get a 429.
  const limit = makeLimiter(config.rateLimit);
  app.get('/health', (_req, res) => res.json({ ok: true }));

  // 1) Checkout: desktop = one-time, server = subscription.
  app.post('/checkout', limit, express.json(), async (req, res) => {
    const product = req.body?.product;
    const price = product === 'server' ? config.priceServer : product === 'desktop' ? config.priceDesktop : null;
    if (!price) return res.status(400).json({ error: 'product must be "desktop" or "server"' });
    try {
      const session = await stripe.checkout.sessions.create({
        mode: product === 'server' ? 'subscription' : 'payment',
        line_items: [{ price, quantity: 1 }],
        customer_email: req.body?.email,
        automatic_tax: { enabled: !!config.stripeTax },
        success_url: `${publicUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${publicUrl}/cancel`,
        metadata: { product },
      });
      res.json({ url: session.url });
    } catch (err) {
      console.error('[checkout]', err.message);
      res.status(502).json({ error: 'checkout failed' });
    }
  });

  // 2) Webhook: raw body + signature verify, then translate the Stripe event.
  app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], config.webhookSecret);
    } catch (err) {
      console.error('[webhook] signature check failed:', err.message);
      // The reason stays in the log above; the caller gets a fixed plain-text line.
      return res.status(400).type('text/plain').send('Webhook Error: signature check failed');
    }
    try {
      const obj = event.data.object;
      if (event.type === 'checkout.session.completed') {
        licensing.checkoutCompleted({
          session_id: obj.id,
          product: obj.metadata?.product || (obj.mode === 'subscription' ? 'server' : 'desktop'),
          email: obj.customer_details?.email || obj.customer_email,
          customer: obj.customer, subscription: obj.subscription,
        });
      } else if (event.type === 'invoice.paid') {
        licensing.renew(obj.subscription, obj.lines?.data?.[0]?.period?.end);
      } else if (event.type === 'customer.subscription.deleted' || event.type === 'invoice.payment_failed') {
        licensing.revoke(obj.subscription || obj.id);
      }
      res.json({ received: true });
    } catch (err) {
      console.error('[webhook]', err);
      res.status(500).end();
    }
  });

  // 3) Key retrieval (the success page polls this once the webhook has run).
  app.get('/key', limit, (req, res) => {
    const lic = licensing.forSession(req.query.session_id);
    if (!lic) return res.status(404).json({ error: 'not ready — webhook pending' });
    res.json({ key: lic.token, type: lic.type, download: `${publicUrl}/download?session_id=${lic.session_id}` });
  });

  app.get('/success', limit, (_req, res) => res.type('html').send(successPage));

  // 4) Gated download of the platform tarball.
  app.get('/download', limit, (req, res) => {
    const lic = licensing.downloadable({ session_id: req.query.session_id, id: req.query.id });
    if (!lic) return res.status(403).send('no valid license');
    const file = artifacts.find(req.query.platform || `${process.platform}-${process.arch}`);
    if (!file) return res.status(404).send('build artifact not found');
    res.download(file);
  });

  // 5) Desktop device binding (one device per licence).
  app.post('/activate', limit, express.json(), (req, res) => {
    const { id, fingerprint } = req.body || {};
    const r = licensing.activate(id, fingerprint);
    if (r.error) {
      const [status, error] = ACTIVATE_ERRORS[r.error];
      return res.status(status).json({ error });
    }
    res.json({ key: r.key });
  });

  // 6) Server-licence heartbeat.
  app.post('/validate', limit, express.json(), (req, res) => res.json(licensing.status(req.body?.id)));

  return app;
}
