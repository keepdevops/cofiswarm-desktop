// Issue a signed license key (manual / testing). Uses the SECRET private key —
// run only on the signing machine/backend.
//
//   node licensing/issue.mjs --type desktop --email a@b.com [--device here|<fp>]
//   node licensing/issue.mjs --type server  --email a@b.com --days 30 --seats 2
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signLicense } from './license.mjs';
import { deviceFingerprint } from '../ccc_scripts/bin/license.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// minimal --flag value parser
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const type = opt('type', 'desktop');
if (type !== 'desktop' && type !== 'server') { console.error('--type must be desktop|server'); process.exit(1); }

const priv = fs.readFileSync(path.join(here, 'keys', 'privkey.pem'), 'utf8');
const days = opt('days');
const deviceArg = opt('device');

const claims = {
  id: 'lic_' + crypto.randomUUID(),
  email: opt('email', 'test@example.com'),
  type,
  edition: opt('edition', 'pro'),
  issued: new Date().toISOString(),
  expires: days ? new Date(Date.now() + Number(days) * 86400000).toISOString() : null,
  device_fp: type === 'desktop' ? (deviceArg === 'here' ? deviceFingerprint() : (deviceArg || null)) : null,
  seats: type === 'server' ? Number(opt('seats', '1')) : null,
};

process.stdout.write(signLicense(claims, priv) + '\n');
