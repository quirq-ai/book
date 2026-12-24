#!/usr/bin/env node
// Tiny client for the booking page's agent API. Claude's 10-minute monitor runs it.
//
//   BOOKING_URL=https://<app>.apps.hello-xo.nl  (or --url)
//   token: BOOKING_TOKEN, or the file in BOOKING_TOKEN_FILE (default ~/.quirq-booking/token)
//
//   node tools/agent.mjs state
//   node tools/agent.mjs pending                     # waiting requests, as JSON
//   node tools/agent.mjs to-invite                   # instant bookings that still need a calendar invite
//   node tools/agent.mjs requests [--status S] [--since ISO]
//   node tools/agent.mjs publish < availability.json # {"busy":[{"start","end"}], "open": [...] optional}
//   node tools/agent.mjs availability                # what was last published
//   node tools/agent.mjs confirm <id> [--invite-id X] [--message "..."] [--start ISO --end ISO]
//   node tools/agent.mjs decline <id> [--message "..."]
//   node tools/agent.mjs cancel <id> [--message "..."]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const url = (flag('url') || process.env.BOOKING_URL || '').replace(/\/$/, '');
const tokenFile = process.env.BOOKING_TOKEN_FILE || path.join(os.homedir(), '.quirq-booking', 'token');
const token = process.env.BOOKING_TOKEN || (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : '');
if (!url) { console.error('set BOOKING_URL or pass --url'); process.exit(2); }
if (!token) { console.error(`no token: set BOOKING_TOKEN or put it in ${tokenFile}`); process.exit(2); }

async function call(method, p, body) {
  const res = await fetch(url + p, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return JSON.parse(text);
}
const out = (x) => console.log(JSON.stringify(x, null, 2));
const readStdin = async () => { const c = []; for await (const x of process.stdin) c.push(x); return JSON.parse(Buffer.concat(c).toString('utf8')); };

// process.exit() right after a fetch crashes Node on Windows, so set the exit code and let it finish.
process.on('uncaughtException', (e) => { console.error(e.message); process.exitCode = 1; });

const [cmd, id] = args;
const status = flag('status'), since = flag('since'), inviteId = flag('invite-id'), message = flag('message'), start = flag('start'), end = flag('end');
switch (cmd) {
  case 'state': out(await call('GET', '/api/agent/state')); break;
  case 'pending': out(await call('GET', '/api/agent/requests?status=pending')); break;
  case 'to-invite': out((await call('GET', '/api/agent/requests?status=confirmed')).filter((r) => r.autoConfirmed && !r.inviteId)); break;
  case 'requests': { const q = new URLSearchParams(); if (status) q.set('status', status); if (since) q.set('since', since); out(await call('GET', `/api/agent/requests?${q}`)); break; }
  case 'availability': out(await call('GET', '/api/agent/availability')); break;
  case 'publish': out(await call('PUT', '/api/agent/availability', await readStdin())); break;
  case 'confirm': case 'decline': case 'cancel':
    if (!id) { console.error(`${cmd} needs a request id`); process.exit(2); }
    out(await call('POST', `/api/agent/requests/${id}`, { action: cmd, inviteId, message, start, end }));
    break;
  default: console.error('commands: state, pending, to-invite, requests, availability, publish, confirm, decline, cancel'); process.exit(2);
}
