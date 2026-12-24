// HTTP server: the public booking page, its JSON API, and the agent API Claude uses to publish times and answer requests.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { APP_ROOT, loadConfig } from './config.js';
import { Store } from './store.js';
import { Booking, BookingError } from './booking.js';
import { CalendarSync } from './calendar-sync.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

/** Fixed-window counter per key. */
export class RateLimit {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.hits = new Map(); }
  take(key, now = Date.now()) {
    const h = this.hits.get(key);
    if (!h || h.reset <= now) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); this.gc(now); return true; }
    if (h.n >= this.limit) return false;
    h.n++;
    return true;
  }
  gc(now) { if (this.hits.size > 5000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k); }
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'cache-control': 'no-store', ...(isJson ? { 'content-type': 'application/json; charset=utf-8' } : {}), ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readJson(req, max = 10_000) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new BookingError('Expected JSON.', 415);
  let size = 0;
  const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw new BookingError('Too much data.', 413); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new BookingError('Bad JSON.', 400); }
}

export function createApp({ config, booking, log = console }) {
  const slotLimit = new RateLimit(120, 10 * 60_000);
  const bookLimit = new RateLimit(8, 60 * 60_000);
  const authFailLimit = new RateLimit(30, 10 * 60_000);
  const publicDir = path.join(APP_ROOT, 'public');
  const agentTokenHash = config.agentToken
    ? crypto.createHash('sha256').update(config.agentToken).digest('hex')
    : config.agentTokenHash;
  const separateDataFilesystem = process.platform === 'linux'
    ? fs.statSync(config.dataDir).dev !== fs.statSync('/').dev
    : null;

  const clientIp = (req) => {
    const fwd = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    return fwd || req.socket.remoteAddress || 'unknown';
  };
  const codeOk = (code) => !config.accessCode || safeEqual(code || '', config.accessCode);

  async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;

    if (req.method === 'GET' && p === '/healthz') {
      return send(res, 200, {
        ok: true, availabilityFresh: booking.fresh(), agentApi: Boolean(agentTokenHash),
        calendarSync: booking.calendarHealth(),
        pendingRequests: booking.store.list((r) => r.status === 'pending').length,
        awaitingInvite: booking.store.list((r) => booking.awaitingInvite(r)).length,
      });
    }

    if (p.startsWith('/api/')) {
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        let sameSite = true;
        if (origin) { try { sameSite = new URL(origin).host === req.headers.host; } catch { sameSite = false; } }
        if (!sameSite) return send(res, 403, { error: 'Cross-site requests are refused.' });
      }

      if (req.method === 'GET' && p === '/api/config') {
        return send(res, 200, { title: config.title, hostName: config.hostName, timezone: booking.hoursInForce().timezone, durations: config.durations, daysAhead: config.daysAhead, codeRequired: Boolean(config.accessCode), invitesFrom: config.invitesFrom || null, requireApproval: config.requireApproval, logo: config.logo ? '/logo' : null });
      }

      if (req.method === 'GET' && p === '/api/slots') {
        if (!slotLimit.take(clientIp(req))) return send(res, 429, { error: 'Too many requests. Try again in a few minutes.' });
        if (!codeOk(url.searchParams.get('code'))) return send(res, 403, { error: 'This booking link needs its access code.' });
        const slots = booking.slots(url.searchParams.get('duration'));
        return send(res, 200, { timezone: booking.hoursInForce().timezone, paused: !booking.fresh(), slots });
      }

      if (req.method === 'POST' && p === '/api/book') {
        if (!bookLimit.take(clientIp(req))) return send(res, 429, { error: 'Too many requests from here. Try again later.' });
        const body = await readJson(req);
        if (body.website) return send(res, 400, { error: 'Request refused.' }); // honeypot field, hidden from people
        if (!codeOk(body.code)) return send(res, 403, { error: 'This booking link needs its access code.' });
        try {
          const item = await booking.book(body);
          log.info(`new request ${item.id} for ${item.start}`);
          return send(res, 201, { ...booking.publicView(item), statusPath: `/r/${item.id}#${item.token}` });
        } catch (e) {
          if (e instanceof BookingError) return send(res, e.status, { error: e.message });
          throw e;
        }
      }

      let m = /^\/api\/requests\/([a-f0-9]{12})$/.exec(p);
      if (m && req.method === 'GET') {
        const item = booking.find(m[1], req.headers['x-request-token']);
        return item ? send(res, 200, booking.publicView(item)) : send(res, 404, { error: 'Request not found.' });
      }
      m = /^\/api\/requests\/([a-f0-9]{12})\/cancel$/.exec(p);
      if (m && req.method === 'POST') {
        const body = await readJson(req);
        const item = await booking.cancelByPeer(m[1], body.token);
        return send(res, 200, booking.publicView(item));
      }

      if (p.startsWith('/api/agent/')) {
        const ip = clientIp(req);
        const auth = String(req.headers.authorization || '');
        const suppliedHash = crypto.createHash('sha256').update(auth.slice(7)).digest('hex');
        if (!agentTokenHash || !auth.startsWith('Bearer ') || !safeEqual(suppliedHash, agentTokenHash)) {
          if (!authFailLimit.take(ip)) return send(res, 429, { error: 'Too many failed attempts.' });
          return send(res, 404, { error: 'Not found.' });
        }
        if (req.method === 'GET' && p === '/api/agent/state') return send(res, 200, {
          ...booking.state(), storage: { separateDataFilesystem },
        });
        if (req.method === 'GET' && p === '/api/agent/availability') return send(res, 200, booking.availabilityView());
        if ((req.method === 'PUT' || req.method === 'POST') && p === '/api/agent/availability') {
          return send(res, 200, await booking.publish(await readJson(req, 1_000_000)));
        }
        if (req.method === 'GET' && p === '/api/agent/requests') {
          return send(res, 200, booking.agentRequests({ status: url.searchParams.get('status') || undefined, since: url.searchParams.get('since') || undefined }));
        }
        m = /^\/api\/agent\/requests\/([a-f0-9]{12})$/.exec(p);
        if (m && req.method === 'POST') return send(res, 200, await booking.decide(m[1], await readJson(req)));
      }
      return send(res, 404, { error: 'Not found.' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { 'content-type': 'text/plain' });
    if (p === '/logo' && config.logo) return send(res, 200, fs.readFileSync(config.logo), { 'content-type': TYPES[path.extname(config.logo).toLowerCase()], 'cache-control': 'no-cache' });
    let file = p === '/' ? 'index.html' : /^\/r\/[a-f0-9]{12}$/.test(p) ? 'status.html' : p.slice(1);
    const full = path.join(publicDir, path.normalize(file));
    if (!full.startsWith(publicDir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return send(res, 404, 'Not found', { 'content-type': 'text/plain' });
    return send(res, 200, fs.readFileSync(full), { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e instanceof BookingError) return send(res, e.status, { error: e.message });
      log.error(`${req.method} ${req.url}: ${e.stack || e.message}`);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
    });
  });
}

/** In the container the data disk may belong to root: take it, then stop being root. */
function dropRoot(dataDir) {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const uid = Number(process.env.RUN_AS_UID || 1000), gid = Number(process.env.RUN_AS_GID || 1000);
  fs.mkdirSync(dataDir, { recursive: true });
  for (const f of [dataDir, ...fs.readdirSync(dataDir).map((x) => path.join(dataDir, x))]) fs.chownSync(f, uid, gid);
  process.setgid(gid);
  process.setuid(uid);
}

export async function main() {
  const log = { info: (m) => console.log(`[booking] ${m}`), error: (m) => console.error(`[booking] ${m}`) };
  const config = loadConfig();
  dropRoot(config.dataDir);
  const store = new Store(config.dataDir);
  const booking = new Booking({ config, store, log });
  if (!config.agentToken && !config.agentTokenHash) log.error('no agent token configured: the agent API is off, so requests cannot be confirmed');
  if (config.calendarUrls.length) {
    booking.calendar.configured = true;
    new CalendarSync({ urls: config.calendarUrls, booking, config, log }).start();
    log.info(`calendar sync on: ${config.calendarUrls.length} feed(s), every ${config.calendarSyncMinutes} min`);
  } else if (config.calendar === 'none') log.info('no calendar: the weekly hours are always offered, minus times booked here');
  else log.info('calendar sync off: times are offered only while the agent publishes busy times');
  setInterval(() => booking.expire().catch((e) => log.error(`expire: ${e.message}`)), 60_000).unref();
  const server = createApp({ config, booking, log });
  server.listen(config.port, '0.0.0.0', () => log.info(`listening on :${config.port}${config.calendar === 'none' ? '' : `; times are offered while availability is under ${config.staleMinutes} min old`}`));
  return server;
}

const entry = process.argv[1] ? pathToFileURL(fs.realpathSync(process.argv[1])).href : '';
if (import.meta.url === entry) main().catch((e) => { console.error(e.message); process.exit(1); });
