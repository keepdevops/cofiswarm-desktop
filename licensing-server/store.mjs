// Tiny JSON-file license store (atomic writes). Fine for low volume; swap for
// Postgres/SQLite if you scale. Records keyed by license id.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file) {
    this.file = file;
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { this.data = { licenses: {} }; }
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
