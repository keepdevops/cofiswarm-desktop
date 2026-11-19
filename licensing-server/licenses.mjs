// Compute layer: the licence lifecycle (issue, renew, revoke, activate, validate).
// Standalone: the store and the signing key are passed in. No file access, no
// environment, no Stripe and no HTTP; server.mjs builds what this needs.
import crypto from 'node:crypto';
import { signLicense } from '../licensing/license.mjs';

const DAY_MS = 86400000;

/** The signed subset of a stored licence record. */
export const claimsOf = (l) => ({
  id: l.id, email: l.email, type: l.type, edition: l.edition,
  issued: l.issued, expires: l.expires, device_fp: l.device_fp, seats: l.seats,
});

/**
 * @param {{ store: { get, bySession, bySubscription, put }, privateKey: string|import('node:crypto').KeyObject,
 *           serverDays?: number|string, now?: () => number }} deps
 */
export function makeLicensing({ store, privateKey, serverDays = 30, now = () => Date.now() }) {
  if (!store) throw new Error('makeLicensing: a store is required');
  if (!privateKey) throw new Error('makeLicensing: a signing key is required');
  const days = Number(serverDays);
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error(`makeLicensing: serverDays must be a positive number, got ${serverDays}`);
  }

  const periodEnd = (sec) => new Date(sec ? sec * 1000 : now() + days * DAY_MS).toISOString();
  const resign = (lic) => {
    lic.token = signLicense(claimsOf(lic), privateKey);
    return store.put(lic);
  };

  function issue({ type, email, session_id, customer, subscription, periodEndSec }) {
    const lic = {
      id: `lic_${crypto.randomUUID()}`, email, type, edition: 'pro',
      issued: new Date(now()).toISOString(),
      expires: type === 'server' ? periodEnd(periodEndSec) : null,
      device_fp: null, seats: type === 'server' ? 1 : null,
      session_id, stripe_customer: customer || null, stripe_subscription: subscription || null,
      devices: [], revoked: false, token: null,
    };
    return resign(lic);
  }

  /** A paid checkout. Idempotent per session: a replayed event issues nothing. */
  function checkoutCompleted({ session_id, product, email, customer, subscription }) {
    if (store.bySession(session_id)) return null;
    return issue({ type: product, email, session_id, customer, subscription });
  }

  /** A paid renewal period: extend and un-revoke a server licence. */
  function renew(subscription, periodEndSec) {
    const lic = subscription && store.bySubscription(subscription);
    if (!lic || lic.type !== 'server') return null;
    lic.expires = periodEnd(periodEndSec);
    lic.revoked = false;
    return resign(lic);
  }

  function revoke(subscription) {
    const lic = store.bySubscription(subscription);
    if (!lic) return null;
    lic.revoked = true;
    return store.put(lic);
  }

  /** Bind a desktop licence to one device. Returns { key } or { error }. */
  function activate(id, fingerprint) {
    const lic = store.get(id);
    if (!lic || lic.revoked) return { error: 'invalid' };
    if (lic.type !== 'desktop') return { error: 'not_desktop' };
    if (!fingerprint) return { error: 'no_fingerprint' };
    if (!lic.devices.includes(fingerprint)) {
      if (lic.devices.length >= 1) return { error: 'other_device' };
      lic.devices.push(fingerprint);
    }
    lic.device_fp = fingerprint;
    return { key: resign(lic).token };
  }

  /** Server-licence heartbeat. */
  function status(id) {
    const lic = store.get(id);
    if (!lic) return { status: 'unknown' };
    if (lic.revoked) return { status: 'revoked' };
    if (lic.expires && now() > Date.parse(lic.expires)) return { status: 'expired', expires: lic.expires };
    return { status: 'active', expires: lic.expires };
  }

  /** The licence for a completed checkout session, or null. */
  const forSession = (session_id) => store.bySession(session_id);

  /** A licence that may download, looked up by session or id; null if none or revoked. */
  function downloadable({ session_id, id }) {
    const lic = store.bySession(session_id) || store.get(id);
    return lic && !lic.revoked ? lic : null;
  }

  return { issue, checkoutCompleted, renew, revoke, activate, status, forSession, downloadable };
}
