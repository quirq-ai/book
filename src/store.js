// Requests and the published availability, each kept in one JSON file written atomically.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`); }
}
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'requests.json');
    this.availFile = path.join(dir, 'availability.json');
    this.items = readJson(this.file, []);
    this.availability = readJson(this.availFile, null);
  }

  save() { writeJson(this.file, this.items); }

  setAvailability(a) { this.availability = a; writeJson(this.availFile, a); }

  add(fields) {
    const now = new Date().toISOString();
    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      token: crypto.randomBytes(18).toString('base64url'),
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      ...fields,
    };
    this.items.push(item);
    this.save();
    return item;
  }

  get(id) { return this.items.find((x) => x.id === id) || null; }

  update(id, patch) {
    const item = this.get(id);
    if (!item) return null;
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    this.save();
    return item;
  }

  list(filter = () => true) { return this.items.filter(filter); }
}
