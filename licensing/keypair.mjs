// Generate the Ed25519 license-signing keypair. Run ONCE.
//   node licensing/keypair.mjs
// Writes:
//   licensing/pubkey.pem        — PUBLIC; committed. Verifies keys with ccc_scripts/bin/license.mjs
//                                 (the app itself no longer checks a key and does not ship it)
//   licensing/keys/privkey.pem  — SECRET; gitignored; lives ONLY on the signing backend
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pubPath = path.join(here, 'pubkey.pem');
const privPath = path.join(here, 'keys', 'privkey.pem');

if (fs.existsSync(privPath) && !process.argv.includes('--force')) {
  console.error(`[keypair] ${privPath} already exists — refusing to overwrite. Pass --force to regenerate.`);
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));
fs.mkdirSync(path.join(here, 'keys'), { recursive: true });
fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

console.log(`[keypair] wrote ${pubPath} (public, commit) and ${privPath} (SECRET — backend only)`);
