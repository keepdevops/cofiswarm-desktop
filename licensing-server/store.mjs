// Tiny JSON-file license store (atomic writes). Fine for low volume; swap for
// Postgres/SQLite if you scale. Records keyed by license id.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file) {
    this.file = file;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error(`[store] cannot read ${file}:`, err.message);
        throw err;
      }
      this.data = { licenses: {} };  // first run: no store yet
      return;
    }
    try {
      this.data = JSON.parse(text);
    } catch (err) {
      // Never fall back to an empty store here: the next put() would write it
      // over every license in the file.
      console.error(`[store] ${file} is not valid JSON; refusing to start:`, err.message);
      throw new Error(`license store ${file} is corrupt: ${err.message}`);
    }
    const licenses = this.data?.licenses;
    if (!licenses || typeof licenses !== 'object' || Array.isArray(licenses)) {
      console.error(`[store] ${file} has no "licenses" object; refusing to start`);
      throw new Error(`license store ${file} is corrupt: expected { "licenses": { … } }`);
    }
  }
  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  get(id) { return this.data.licenses[id] || null; }
  bySession(sid) { return Object.values(this.data.licenses).find(l => l.session_id === sid) || null; }
  bySubscription(sub) { return Object.values(this.data.licenses).find(l => l.stripe_subscription === sub) || null; }
  put(lic) { this.data.licenses[lic.id] = lic; this._save(); return lic; }
}
