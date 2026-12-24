import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { Booking } from '../src/booking.js';
import { createApp } from '../src/server.js';
import { CalendarSync } from '../src/calendar-sync.js';

const TOKEN = 'agent-token-0123456789abcdefghijkl';
const SECRET = 'https://calendar.google.com/calendar/ical/suraj%40quirq.ai/private-0123456789abcdef0123456789abcdef/basic.ics';
const quiet = { info() {}, error() {} };

const event = (uid, start, end, extra = []) => ['BEGIN:VEVENT', `DTSTART:${start}`, `DTEND:${end}`, `UID:${uid}`, 'STATUS:CONFIRMED', 'TRANSP:OPAQUE', ...extra, 'END:VEVENT'];
const feed = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:suraj@quirq.ai', 'X-WR-TIMEZONE:America/New_York', ...events.flat(), 'END:VCALENDAR', ''].join('\r\n');

async function start(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'booking-sync-'));
  const cfgFile = path.join(tmp, 'booking.json');
  const example = JSON.parse(fs.readFileSync(new URL('../config/booking.example.json', import.meta.url)));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...example, agentTokenFile: '', agentToken: TOKEN, staleMinutes: 45, calendarUrl: SECRET, ...extra }));
  const config = loadConfig({ CONFIG_FILE: cfgFile, DATA_DIR: path.join(tmp, 'data') });
  const c = { clock: new Date('2026-12-02T18:45:00Z'), config, fetched: [] }; // Wed 2 Dec, 1:45 PM New York
  c.booking = new Booking({ config, store: new Store(config.dataDir), log: quiet, now: () => c.clock });
  c.booking.calendar.configured = true;
  c.respond = () => new Response(feed(), { status: 200 });
  const fetchImpl = async (url) => { c.fetched.push(url); return c.respond(); };
  c.sync = new CalendarSync({ urls: config.calendarUrls, booking: c.booking, config, log: quiet, fetchImpl, now: () => c.clock });
  c.server = createApp({ config, booking: c.booking, log: quiet });
  await new Promise((r) => c.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${c.server.address().port}`;
  c.get = async (p, agent) => { const r = await fetch(base + p, { headers: agent ? { authorization: `Bearer ${TOKEN}` } : {} }); return { status: r.status, text: await r.clone().text(), body: await r.json().catch(() => null) }; };
  c.send = async (method, p, b, agent) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(agent ? { authorization: `Bearer ${TOKEN}` } : {}) }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  c.slots = async () => (await c.get('/api/slots?duration=30')).body;
  c.stop = async () => { await new Promise((r) => c.server.close(r)); fs.rmSync(tmp, { recursive: true, force: true }); };
  return c;
}
const peer = (start, extra = {}) => ({ start, duration: 30, name: 'Ada Lovelace', email: 'ada@example.com', topic: 'Ledger app review', tz: 'Europe/London', ...extra });

test('the page stays live from the calendar feed alone, with no agent publishing', async (t) => {
  const c = await start();
  t.after(c.stop);

  // Before the first read nothing is offered
  assert.equal((await c.slots()).paused, true);
  let h = (await c.get('/healthz')).body;
  assert.deepEqual(h.calendarSync, { configured: true, ok: false, lastSyncAt: null, lastError: null });

  // Fri 4 Dec 10:00-11:00 New York is in the calendar
  c.respond = () => new Response(feed(event('m1', '20261204T150000Z', '20261204T160000Z')), { status: 200 });
  assert.deepEqual(await c.sync.syncOnce(), { ok: true, busy: 1, events: 1 });
  assert.deepEqual(c.fetched, [SECRET]);
  let s = await c.slots();
  assert.equal(s.paused, false);
  assert.equal(s.timezone, 'America/New_York');
  let starts = s.slots.map((x) => x.start);
  assert.ok(starts.includes('2026-12-04T17:00:00.000Z'), 'Fri 12:00 is open');
  for (const x of ['2026-12-04T15:00:00.000Z', '2026-12-04T15:30:00.000Z', '2026-12-04T16:00:00.000Z', '2026-12-04T14:30:00.000Z']) assert.ok(!starts.includes(x), `busy or buffer ${x}`);

  // A peer books Fri 3:00 PM New York; the hold blocks the slot even before the calendar shows it
  const slot = '2026-12-04T20:00:00.000Z';
  const r = await c.send('POST', '/api/book', peer(slot));
  assert.equal(r.status, 201);
  assert.equal((await c.send('POST', '/api/book', peer(slot, { email: 'bob@example.com' }))).status, 409, 'no double booking');
  h = (await c.get('/healthz')).body;
  assert.equal(h.pendingRequests, 1);

  // Suraj adds a meeting over that time in Google Calendar: the next read reports the clash
  c.clock = new Date(c.clock.getTime() + 5 * 60000);
  c.respond = () => new Response(feed(event('m1', '20261204T150000Z', '20261204T160000Z'), event('m2', '20261204T194500Z', '20261204T203000Z')), { status: 200 });
  await c.sync.syncOnce();
  const st = (await c.get('/api/agent/state', true)).body;
  assert.equal(st.calendar.busy, 2);
  assert.deepEqual(st.calendar.pendingClashes, [r.body.id]);
  assert.equal(st.availability, null, 'no agent publish needed');

  // Every 5 minutes for hours: still live
  for (let i = 0; i < 30; i++) { c.clock = new Date(c.clock.getTime() + 5 * 60000); await c.sync.syncOnce(); }
  assert.equal((await c.slots()).paused, false);

  // The feed fails: the last good read is used until it is staleMinutes old, then booking pauses
  c.respond = () => new Response('Not Found', { status: 404 });
  c.clock = new Date(c.clock.getTime() + 5 * 60000);
  assert.equal((await c.sync.syncOnce()).ok, false);
  assert.equal((await c.slots()).paused, false);
  c.clock = new Date(c.clock.getTime() + 41 * 60000);
  s = await c.slots();
  assert.equal(s.paused, true); assert.equal(s.slots.length, 0);
  assert.equal((await c.send('POST', '/api/book', peer('2026-12-07T17:00:00.000Z'))).status, 503);
  const health = await c.get('/healthz');
  assert.equal(health.body.calendarSync.ok, false);
  assert.match(health.body.calendarSync.lastError, /HTTP 404/);

  // Network failures and sign-in pages are reported too
  c.respond = () => { throw new TypeError('fetch failed'); };
  assert.equal((await c.sync.syncOnce()).error, 'could not reach the calendar');
  c.respond = () => new Response('<html>Sign in</html>', { status: 200 });
  assert.match((await c.sync.syncOnce()).error, /did not return a calendar/);

  // It comes back by itself when the feed works again
  c.respond = () => new Response(feed(), { status: 200 });
  await c.sync.syncOnce();
  assert.equal((await c.slots()).paused, false);
  assert.equal((await c.get('/healthz')).body.calendarSync.ok, true);

  // The secret address never appears in any answer
  for (const p of ['/healthz', '/api/config', '/api/slots?duration=30']) assert.ok(!(await c.get(p)).text.includes('private-'), p);
  for (const p of ['/api/agent/state', '/api/agent/availability']) assert.ok(!(await c.get(p, true)).text.includes('private-'), p);
});

test('travel windows from the agent work together with the calendar feed', async (t) => {
  const c = await start();
  t.after(c.stop);
  // Calendar: busy Sat 5 Dec 09:00-09:30 UTC
  c.respond = () => new Response(feed(event('t1', '20261205T090000Z', '20261205T093000Z')), { status: 200 });
  await c.sync.syncOnce();
  // While travelling Suraj is free Sat 08:30-11:00 UTC only
  const pub = await c.send('PUT', '/api/agent/availability', { busy: [], open: [{ start: '2026-12-05T08:30:00Z', end: '2026-12-05T11:00:00Z' }] }, true);
  assert.equal(pub.status, 200);
  // 09:00-09:30 is busy and the 15-minute buffer rules out 08:30 and 09:30
  assert.deepEqual((await c.slots()).slots.map((x) => x.start), ['2026-12-05T10:00:00.000Z', '2026-12-05T10:30:00.000Z']);
  // Hours later the agent hasn't published again: the windows stay, the calendar keeps busy times current
  c.clock = new Date(c.clock.getTime() + 3 * 3600000);
  await c.sync.syncOnce();
  const s = await c.slots();
  assert.equal(s.paused, false);
  assert.deepEqual(s.slots.map((x) => x.start), ['2026-12-05T10:00:00.000Z', '2026-12-05T10:30:00.000Z']);
});

test('settings: the address comes from a private file, webcal works, plain http and short refresh gaps are refused', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'booking-cfg-'));
  const urlFile = path.join(tmp, 'calendar-url');
  fs.writeFileSync(urlFile, '# Google Calendar > Settings > Integrate calendar > Secret address in iCal format\nwebcal://calendar.google.com/calendar/ical/x/private-abc/basic.ics\n');
  const cfg = path.join(tmp, 'b.json');
  fs.writeFileSync(cfg, JSON.stringify({ calendarUrlFile: urlFile }));
  const c = loadConfig({ CONFIG_FILE: cfg });
  assert.deepEqual(c.calendarUrls, ['https://calendar.google.com/calendar/ical/x/private-abc/basic.ics']);
  assert.equal(c.calendarSyncMinutes, 5);
  assert.equal(loadConfig({ CONFIG_FILE: cfg, CALENDAR_URL_FILE: path.join(tmp, 'missing') }).calendarUrls.length, 0);
  assert.throws(() => loadConfig({ CONFIG_FILE: cfg, CALENDAR_URL: 'http://example.com/a.ics' }), /https/);
  assert.throws(() => loadConfig({ CONFIG_FILE: cfg, CALENDAR_SYNC_MINUTES: '30', STALE_MINUTES: '45' }), /twice/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
