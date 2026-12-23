// Presentation layer: one request limiter for the licence routes. Standalone: it
// reads nothing from the environment; createApp passes the numbers in.
import { rateLimit } from 'express-rate-limit';

/**
 * @param {{ windowMs?: number, max?: number }} [opts]
 * A per-IP cap. Over it, the caller gets 429 and the refusal is logged.
 */
export function makeLimiter({ windowMs = 60_000, max = 60 } = {}) {
  if (!Number.isInteger(max) || max < 1) throw new Error(`makeLimiter: max must be a positive integer, got ${max}`);
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      console.error(`[rate-limit] ${req.ip} refused on ${req.method} ${req.path}`);
      res.status(429).json({ error: 'too many requests' });
    },
  });
}
