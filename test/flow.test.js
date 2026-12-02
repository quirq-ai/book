import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { Booking } from '../src/booking.js';
import { createApp } from '../src/server.js';

const TOKEN = 'agent-token-0123456789abcdefghijkl';
const quiet = { info() {}, error() {} };

async function start(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'booking-'));
  const cfgFile = path.join(tmp, 'booking.json');
  const example = JSON.parse(fs.readFileSync(new URL('../config/booking.example.json', import.meta.url)));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...example, timezone: 'Asia/Kolkata', hours: 'mon-fri 10:00-13:00,15:00-19:00', staleMinutes: 45, agentTokenFile: '', agentToken: TOKEN, ...extra }));
  const config = loadConfig({ CONFIG_FILE: cfgFile, DATA_DIR: path.join(tmp, 'data') });
  const ctx = { clock: new Date('2026-12-02T18:45:00Z') }; // Thu 3 Dec 00:15 IST
  ctx.booking = new Booking({ config, store: new Store(config.dataDir), log: quiet, now: () => ctx.clock });
  ctx.server = createApp({ config, booking: ctx.booking, log: quiet });
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  ctx.base = `http://127.0.0.1:${ctx.server.address().port}`;
  ctx.config = config;
  ctx.stop = async () => { await new Promise((r) => ctx.server.close(r)); fs.rmSync(tmp, { recursive: true, force: true }); };
  const hdr = (h, agent) => ({ ...(agent ? { authorization: `Bearer ${TOKEN}` } : {}), ...h });
  ctx.get = async (p, { agent, headers } = {}) => { const r = await fetch(ctx.base + p, { headers: hdr(headers, agent) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  ctx.send = async (method, p, b, { agent, headers } = {}) => { const r = await fetch(ctx.base + p, { method, headers: hdr({ 'content-type': 'application/json', ...headers }, agent), body: JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  return ctx;
}
const peer = (start, extra = {}) => ({ start, duration: 30, name: 'Ada Lovelace', email: 'ada@example.com', topic: 'Ledger app review', tz: 'America/New_York', ...extra });
const idOf = (b) => b.statusPath.replace('/r/', '').split('#');

test('agent publishes, peers book, agent confirms; no double booking', async (t) => {
  const c = await start();
  t.after(c.stop);

  // Nothing is offered before Claude publishes
  let s = await c.get('/api/slots?duration=30');
  assert.equal(s.status, 200); assert.equal(s.body.paused, true); assert.equal(s.body.slots.length, 0);
  assert.equal((await c.send('POST', '/api/book', peer('2026-12-04T06:00:00.000Z'))).status, 503);

  // Agent API needs the token
  assert.equal((await c.get('/api/agent/state')).status, 404);
  assert.equal((await c.get('/api/agent/state', { headers: { authorization: 'Bearer wrong' } })).status, 404);

  // Claude publishes Suraj's busy time: Fri 4 Dec 15:00-16:00 IST
  const pub = await c.send('PUT', '/api/agent/availability', { busy: [{ start: '2026-12-04T09:30:00Z', end: '2026-12-04T10:30:00Z' }], source: 'suraj@quirq.ai' }, { agent: true });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.version, 1);
  s = await c.get('/api/slots?duration=30');
  const starts = s.body.slots.map((x) => x.start);
  assert.equal(s.body.paused, false);
  assert.ok(!starts.includes('2026-12-04T09:30:00.000Z') && !starts.includes('2026-12-04T09:00:00.000Z') && !starts.includes('2026-12-04T10:30:00.000Z'), 'busy plus buffers');
  assert.ok(starts.includes('2026-12-04T11:00:00.000Z'));
  assert.ok(starts.every((x) => new Date(x) >= new Date('2026-12-03T06:45:00Z')), '12h notice');

  // Two peers race for the same slot: exactly one wins
  const slot = '2026-12-04T06:00:00.000Z';
  const [a, b] = await Promise.all([c.send('POST', '/api/book', peer(slot)), c.send('POST', '/api/book', peer(slot, { email: 'bob@example.com', name: 'Bob' }))]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const win = a.status === 201 ? a : b;
  const [id, token] = idOf(win.body);
  // and the neighbours inside the buffer are gone too
  s = await c.get('/api/slots?duration=30');
  for (const x of [slot, '2026-12-04T05:30:00.000Z', '2026-12-04T06:30:00.000Z']) assert.ok(!s.body.slots.some((y) => y.start === x), x);
  // a 60-min request overlapping it is refused
  assert.equal((await c.send('POST', '/api/book', peer('2026-12-04T05:30:00.000Z', { duration: 60, email: 'cy@example.com' }))).status, 409);
  // off-grid times are refused
  assert.equal((await c.send('POST', '/api/book', peer('2026-12-04T07:15:00.000Z', { email: 'cy@example.com' }))).status, 409);

  // Claude sees it
  const pending = await c.get('/api/agent/requests?status=pending', { agent: true });
  assert.equal(pending.body.length, 1);
  assert.equal(pending.body[0].id, id);
  assert.ok(!('token' in pending.body[0]), 'peer tokens never leave');

  // Republishing keeps the hold even if the calendar doesn't show the meeting yet
  await c.send('PUT', '/api/agent/availability', { busy: [] }, { agent: true });
  s = await c.get('/api/slots?duration=30');
  assert.ok(!s.body.slots.some((y) => y.start === slot));

  // Claude sends the invite and confirms
  const conf = await c.send('POST', `/api/agent/requests/${id}`, { action: 'confirm', inviteId: 'gcal-abc', message: 'Meet link is in the invite.' }, { agent: true });
  assert.equal(conf.body.status, 'confirmed');
  assert.equal((await c.send('POST', `/api/agent/requests/${id}`, { action: 'confirm' }, { agent: true })).body.status, 'confirmed', 'idempotent');
  assert.equal((await c.send('POST', `/api/agent/requests/${id}`, { action: 'decline' }, { agent: true })).status, 409);
  const view = await c.get(`/api/requests/${id}`, { headers: { 'x-request-token': token } });
  assert.equal(view.body.status, 'confirmed'); assert.equal(view.body.message, 'Meet link is in the invite.');
  assert.equal((await c.get(`/api/requests/${id}`)).status, 404, 'status needs the token');

  // A busy time published over a waiting request is reported back
  const r2 = await c.send('POST', '/api/book', peer('2026-12-07T05:00:00.000Z', { email: 'bob@example.com', name: 'Bob' }));
  const [id2, tok2] = idOf(r2.body);
  const clash = await c.send('PUT', '/api/agent/availability', { busy: [['2026-12-07T04:30:00Z', '2026-12-07T06:00:00Z']] }, { agent: true });
  assert.deepEqual(clash.body.pendingClashes, [id2]);
  await c.send('POST', `/api/agent/requests/${id2}`, { action: 'decline', message: 'Something came up at that time.' }, { agent: true });
  assert.equal((await c.get(`/api/requests/${id2}`, { headers: { 'x-request-token': tok2 } })).body.status, 'declined');

  // Peer cancels their own waiting request; the time opens again
  await c.send('PUT', '/api/agent/availability', { busy: [] }, { agent: true });
  const r3 = await c.send('POST', '/api/book', peer('2026-12-08T05:00:00.000Z', { email: 'dee@example.com' }));
  const [id3, tok3] = idOf(r3.body);
  assert.equal((await c.send('POST', `/api/requests/${id3}/cancel`, { token: 'nope' })).status, 404);
  assert.equal((await c.send('POST', `/api/requests/${id3}/cancel`, { token: tok3 })).body.status, 'cancelled');
  assert.ok((await c.get('/api/slots?duration=30')).body.slots.some((y) => y.start === '2026-12-08T05:00:00.000Z'));

  // Open windows replace the weekly hours: one Saturday window only
  await c.send('PUT', '/api/agent/availability', { busy: [], open: [{ start: '2026-12-05T08:30:00Z', end: '2026-12-05T10:00:00Z' }] }, { agent: true });
  s = await c.get('/api/slots?duration=30');
  assert.deepEqual(s.body.slots.map((x) => x.start), ['2026-12-05T08:30:00.000Z', '2026-12-05T09:00:00.000Z', '2026-12-05T09:30:00.000Z']);

  // Stale availability pauses booking
  c.clock = new Date(c.clock.getTime() + 46 * 60000);
  s = await c.get('/api/slots?duration=30');
  assert.equal(s.body.paused, true); assert.equal(s.body.slots.length, 0);
  const st = await c.get('/api/agent/state', { agent: true });
  assert.equal(st.body.availability.fresh, false);
  assert.equal(st.body.requests.confirmed, 1);

  // Unanswered requests expire after their time
  await c.send('PUT', '/api/agent/availability', { busy: [], open: null }, { agent: true });
  const r4 = await c.send('POST', '/api/book', peer('2026-12-09T05:00:00.000Z', { email: 'eve@example.com' }));
  const [id4] = idOf(r4.body);
  c.clock = new Date('2026-12-10T00:00:00Z');
  await c.booking.expire();
  assert.equal((await c.get(`/api/agent/requests?status=expired`, { agent: true })).body[0].id, id4);

  // Everything survives a restart
  const again = new Store(c.config.dataDir);
  assert.equal(again.list().length, 4);
  assert.ok(again.availability.version >= 6);
});

test('bad input and abuse are refused', async (t) => {
  const c = await start({ accessCode: 'peers-2026' });
  t.after(c.stop);
  assert.equal((await c.send('PUT', '/api/agent/availability', { busy: [{ start: 'x', end: 'y' }] }, { agent: true })).status, 400);
  assert.equal((await c.send('PUT', '/api/agent/availability', {}, { agent: true })).status, 400);
  assert.equal((await c.send('PUT', '/api/agent/availability', { busy: [] }, { agent: true })).status, 200);
  assert.equal((await c.get('/api/slots?duration=30')).status, 403, 'code needed');
  const ok = await c.get('/api/slots?duration=30&code=peers-2026');
  const open = ok.body.slots.map((x) => x.start);
  const P = (s, e = {}) => peer(s, { code: 'peers-2026', ...e });
  assert.equal((await c.send('POST', '/api/book', peer(open[0]))).status, 403);
  assert.equal((await c.send('POST', '/api/book', P(open[0], { website: 'spam' }))).status, 400, 'honeypot');
  assert.equal((await c.send('POST', '/api/book', P(open[0], { email: 'nope' }))).status, 400);
  assert.equal((await c.send('POST', '/api/book', P(open[0], { duration: 45 }))).status, 400);
  assert.equal((await c.send('POST', '/api/book', P(open[0]), { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await c.send('POST', '/api/book', P(open[0]))).status, 201);
  assert.equal((await c.send('POST', '/api/book', P(open[3]))).status, 201);
  assert.equal((await c.send('POST', '/api/book', P(open[6]))).status, 429, 'two waiting per email');
  assert.equal((await c.send('POST', '/api/agent/requests/0123456789ab', { action: 'confirm' }, { agent: true })).status, 404);
  const page = await fetch(`${c.base}/`);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(`${c.base}/%2e%2e/config/booking.example.json`)).status, 404);
  assert.equal((await fetch(`${c.base}/r/0123456789ab`)).status, 200);
});

test('the agent client script works against the server', async (t) => {
  const c = await start();
  t.after(c.stop);
  const run = (args, input) => new Promise((resolve) => {
    const p = execFile(process.execPath, [fileURLToPath(new URL('../tools/agent.mjs', import.meta.url)), ...args], { env: { ...process.env, BOOKING_URL: c.base, BOOKING_TOKEN: TOKEN } }, (err, stdout, stderr) => resolve({ code: err?.code || 0, out: stdout, err: stderr }));
    if (input !== undefined) { p.stdin.end(input); }
  });
  let r = await run(['publish'], JSON.stringify({ busy: [] }));
  assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out).version, 1);
  const slot = (await c.get('/api/slots?duration=30')).body.slots[0].start;
  const [id] = idOf((await c.send('POST', '/api/book', peer(slot))).body);
  r = await run(['pending']);
  assert.equal(JSON.parse(r.out)[0].id, id);
  r = await run(['confirm', id, '--invite-id', 'ev1']);
  assert.equal(JSON.parse(r.out).status, 'confirmed');
  r = await run(['state']);
  assert.equal(JSON.parse(r.out).requests.confirmed, 1);
  r = await run(['decline', id]);
  assert.equal(r.code, 1);
});

test('deployment authenticates agents using only a token hash', async (t) => {
  const hash = crypto.createHash('sha256').update(TOKEN).digest('hex');
  const c = await start({ agentToken: '', agentTokenHash: hash });
  t.after(c.stop);
  assert.equal((await c.get('/healthz')).body.agentApi, true);
  assert.equal((await c.get('/api/agent/state', { agent: true })).status, 200);
  assert.equal((await c.get('/api/agent/state')).status, 404);
  assert.equal((await c.get('/api/agent/state', { headers: { authorization: `Bearer ${hash}` } })).status, 404);
  assert.equal((await c.get('/api/agent/state', { headers: { authorization: 'Bearer wrong' } })).status, 404);
  assert.equal((await c.send('PUT', '/api/agent/availability', { busy: [], open: [] }, { agent: true })).status, 200);
  assert.ok(!JSON.stringify((await c.get('/api/config')).body).includes(hash));
});

test('agent can change the weekly hours and keep open windows across publishes', async () => {
  const c = await start();
  try {
    // Switch to New York hours through the API, no redeploy needed
    let r = await c.send('PUT', '/api/agent/availability', { busy: [], hours: 'mon-fri 10:00-13:00,15:00-18:00', timezone: 'America/New_York' }, { agent: true });
    assert.equal(r.status, 200); assert.equal(r.body.hoursFrom, 'agent'); assert.equal(r.body.timezone, 'America/New_York');
    let s = await c.get('/api/slots?duration=30');
    assert.equal(s.body.timezone, 'America/New_York');
    // Fri 4 Dec in New York: first slot 10:00 EST = 15:00Z, last before the lunch gap ends 13:00 EST
    const fri = s.body.slots.filter((x) => x.start.startsWith('2026-12-04'));
    assert.equal(fri[0].start, '2026-12-04T15:00:00.000Z');
    assert.ok(fri.every((x) => { const h = new Date(x.start).getUTCHours(); return (h >= 15 && h < 18) || (h >= 20 && h < 23); }));
    // A later publish without hours keeps them
    r = await c.send('PUT', '/api/agent/availability', { busy: [] }, { agent: true });
    assert.equal(r.body.hoursFrom, 'agent');
    // Travel: one-off open windows in his local time, kept by a publish that leaves "open" out
    r = await c.send('PUT', '/api/agent/availability', { busy: [], open: [{ start: '2026-12-05T09:00:00+05:30', end: '2026-12-05T11:00:00+05:30' }] }, { agent: true });
    assert.equal(r.body.openWindows, 1);
    r = await c.send('PUT', '/api/agent/availability', { busy: [{ start: '2026-12-05T03:30:00Z', end: '2026-12-05T04:00:00Z' }] }, { agent: true });
    assert.equal(r.body.openWindows, 1);
    s = await c.get('/api/slots?duration=30');
    assert.ok(s.body.slots.length > 0 && s.body.slots.every((x) => x.start >= '2026-12-05T03:30:00.000Z' && x.end <= '2026-12-05T05:30:00.000Z'));
    assert.ok(!s.body.slots.some((x) => x.start < '2026-12-05T04:15:00.000Z')); // busy 03:30-04:00 plus 15 min buffer
    // Windows that have passed drop off on their own
    c.clock = new Date('2026-12-05T06:00:00Z');
    r = await c.send('PUT', '/api/agent/availability', { busy: [] }, { agent: true });
    assert.equal(r.body.openWindows, null);
    // open: null and hours: null go back to the defaults
    await c.send('PUT', '/api/agent/availability', { busy: [], open: [{ start: '2026-12-08T10:00:00Z', end: '2026-12-08T11:00:00Z' }] }, { agent: true });
    r = await c.send('PUT', '/api/agent/availability', { busy: [], open: null, hours: null }, { agent: true });
    assert.equal(r.body.openWindows, null); assert.equal(r.body.hoursFrom, 'config'); assert.equal(r.body.timezone, 'Asia/Kolkata');
    // Bad input is refused
    r = await c.send('PUT', '/api/agent/availability', { busy: [], hours: 'someday', timezone: 'America/New_York' }, { agent: true });
    assert.equal(r.status, 400);
    r = await c.send('PUT', '/api/agent/availability', { busy: [], hours: 'mon 09:00-10:00', timezone: 'Mars/Base' }, { agent: true });
    assert.equal(r.status, 400);
    const st = await c.get('/api/agent/state', { agent: true });
    assert.equal(st.body.hours.from, 'config');
  } finally { await c.stop(); }
});
