import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { Booking } from '../src/booking.js';
import { createApp } from '../src/server.js';

const TOKEN = 'agent-token-0123456789abcdefghijkl';
const quiet = { info() {}, error() {} };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-setup-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('setup asks for every decision, saves the answers and reports when it is ready', (t) => {
  const dir = tmpDir(t);
  const run = (...args) => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/setup.mjs', import.meta.url)), ...args], { encoding: 'utf8', env: { ...process.env, BOOK_CONFIG_DIR: dir } });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'booking.json'), 'utf8'));

  assert.equal(run('--check').code, 1);
  assert.equal(run().code, 0);
  let r = run('--check');
  assert.equal(r.code, 1);
  for (const word of ['name:', 'logo:', 'calendar:', 'approval:']) assert.ok(r.text.includes(`- ${word}`), `${word} in ${r.text}`);

  // Bad answers change nothing
  const before = JSON.stringify(saved());
  for (const bad of [['--timezone', 'Mars/Base'], ['--hours', 'someday'], ['--approval', 'maybe'], ['--calendar', 'paper'], ['--logo', path.join(dir, 'nope.png')], ['--name', ' '], ['--colour', 'red']]) assert.equal(run(...bad).code, 1, bad.join(' '));
  assert.equal(JSON.stringify(saved()), before);

  const logo = path.join(dir, 'my-logo.svg');
  fs.writeFileSync(logo, SVG);
  r = run('--name', 'Ada Lovelace', '--logo', logo, '--calendar', 'none', '--approval', 'no', '--timezone', 'Europe/London', '--durations', '15,45');
  assert.equal(r.code, 0, r.text);
  r = run('--check');
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /READY to deploy/);
  assert.equal(saved().title, 'Book time with Ada Lovelace');
  assert.deepEqual(saved().durations, [15, 45]);
  assert.equal(fs.readFileSync(path.join(dir, 'logo.svg'), 'utf8'), SVG);

  // One change keeps the rest; the token stays private and unchanged
  const hash = saved().agentTokenHash;
  assert.equal(run('--logo', 'none', '--approval', 'yes').code, 0);
  assert.equal(saved().hostName, 'Ada Lovelace'); assert.equal(saved().requireApproval, true); assert.equal(saved().logo, '');
  assert.equal(saved().agentTokenHash, hash);
  assert.ok(!r.text.includes(fs.readFileSync(path.join(dir, 'agent-token'), 'utf8').trim()));

  // A calendar needs its address before deploying
  assert.equal(run('--calendar', 'ical').code, 0);
  r = run('--check');
  assert.equal(r.code, 1); assert.match(r.text, /calendar address/);
  fs.writeFileSync(path.join(dir, 'calendar-url'), 'https://calendar.example.com/private-abc/basic.ics\n');
  r = run('--check');
  assert.equal(r.code, 0, r.text); assert.ok(!r.text.includes('private-abc'));
});

async function start(t, extra) {
  const tmp = tmpDir(t);
  const file = path.join(tmp, 'booking.json');
  fs.writeFileSync(path.join(tmp, 'logo.svg'), SVG);
  fs.writeFileSync(file, JSON.stringify({ hostName: 'Ada', timezone: 'UTC', hours: 'mon-fri 10:00-17:00', agentToken: TOKEN, ...extra(tmp) }));
  const config = loadConfig({ CONFIG_FILE: file, CALENDAR_URL_FILE: path.join(tmp, 'none'), DATA_DIR: path.join(tmp, 'data') });
  const booking = new Booking({ config, store: new Store(config.dataDir), log: quiet, now: () => new Date('2026-12-02T18:00:00Z') });
  const server = createApp({ config, booking, log: quiet });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, headers = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  return { base, call, agent: { authorization: `Bearer ${TOKEN}` } };
}
const guest = (start, email = 'bob@example.com') => ({ start, duration: 30, name: 'Bob', email, topic: 'Hello', tz: 'UTC' });

test('no calendar and no approval: hours are open and a picked time is confirmed at once', async (t) => {
  const c = await start(t, (tmp) => ({ calendar: 'none', requireApproval: false, logo: path.join(tmp, 'logo.svg') }));
  const cfg = (await c.call('GET', '/api/config')).body;
  assert.equal(cfg.requireApproval, false); assert.equal(cfg.logo, '/logo');
  const logo = await fetch(`${c.base}/logo`);
  assert.equal(logo.headers.get('content-type'), 'image/svg+xml'); assert.equal(await logo.text(), SVG);

  assert.equal((await c.call('GET', '/api/slots?duration=30')).body.paused, false);
  const at = '2026-12-04T10:00:00.000Z';
  const made = await c.call('POST', '/api/book', guest(at));
  assert.equal(made.status, 201); assert.equal(made.body.status, 'confirmed'); assert.equal(made.body.awaitingInvite, true);
  assert.equal((await c.call('POST', '/api/book', guest(at, 'cy@example.com'))).status, 409, 'no double booking');

  // The agent sends the invite and records it; the guest can't cancel here after that
  assert.equal((await c.call('GET', '/healthz')).body.awaitingInvite, 1);
  const [id, token] = made.body.statusPath.replace('/r/', '').split('#');
  assert.equal((await c.call('POST', `/api/agent/requests/${id}`, { action: 'confirm', inviteId: 'ev1' }, c.agent)).body.inviteId, 'ev1');
  assert.equal((await c.call('GET', '/healthz')).body.awaitingInvite, 0);
  assert.equal((await c.call('POST', `/api/requests/${id}/cancel`, { token })).status, 409);

  // Before the invite goes out, the guest can cancel and the time opens again
  const second = await c.call('POST', '/api/book', guest('2026-12-04T12:00:00.000Z'));
  const [id2, token2] = second.body.statusPath.replace('/r/', '').split('#');
  assert.equal((await c.call('POST', '/api/book', guest('2026-12-04T14:00:00.000Z'))).status, 429, 'one address cannot fill the calendar');
  assert.equal((await c.call('POST', `/api/requests/${id2}/cancel`, { token: token2 })).body.status, 'cancelled');
  assert.equal((await c.call('POST', '/api/book', guest('2026-12-04T12:00:00.000Z', 'cy@example.com'))).status, 201);
});

test('approval stays on by default, and bad values are refused', async (t) => {
  const c = await start(t, () => ({ calendar: 'none', logo: 'none' }));
  assert.equal((await c.call('GET', '/api/config')).body.logo, null);
  const made = await c.call('POST', '/api/book', guest('2026-12-04T10:00:00.000Z'));
  assert.equal(made.body.status, 'pending'); assert.equal(made.body.canCancel, true);
  assert.equal(loadConfig({ REQUIRE_APPROVAL: 'false' }).requireApproval, false);
  assert.throws(() => loadConfig({ REQUIRE_APPROVAL: 'sometimes' }), /requireApproval/);
  assert.throws(() => loadConfig({ CALENDAR: 'paper' }), /calendar must be/);
  assert.throws(() => loadConfig({ LOGO: 'src/server.js' }), /logo must be/);
});
