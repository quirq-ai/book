#!/usr/bin/env node
// Prepares config/booking.json and the agent token. Coding agents run it with the host's answers
// (see AGENTS.md); it can be run again at any time and only changes what you pass.
//
//   node tools/setup.mjs --name "Ada Lovelace" --timezone Europe/London --logo none --calendar ical --approval yes
//   node tools/setup.mjs --check       what is set, and what still has to be decided before deploying
//
//   --name        host name shown on the page (also sets the title, unless --title is given)
//   --title       page title                          --timezone    IANA zone, e.g. Asia/Kolkata
//   --logo        path to an svg/png/jpg/webp, or none (the page then shows the name)
//   --calendar    ical (Book reads a private iCal address), agent (an agent publishes busy times), none
//   --approval    yes (you confirm each request) or no (a picked time is booked at once)
//   --hours       "mon-fri 10:00-13:00,15:00-18:00"   --durations   30,60
//   --access-code a code guests must enter, or none   --invites-from address shown as the invite's sender, or none
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { APP_ROOT, loadConfig, LOGO_TYPES } from '../src/config.js';

const dir = process.env.BOOK_CONFIG_DIR || fileURLToPath(new URL('../config/', import.meta.url));
const tokenFile = path.join(dir, 'agent-token');
const configFile = path.join(dir, 'booking.json');
const feedFile = path.join(dir, 'calendar-url');
const example = new URL('../config/booking.example.json', import.meta.url);
const PLACEHOLDER = JSON.parse(fs.readFileSync(example, 'utf8')).hostName;
const fail = (message) => { console.error(message); process.exit(1); };

let opts;
try {
  const text = { type: 'string' };
  opts = parseArgs({ options: {
    check: { type: 'boolean' }, name: text, title: text, timezone: text, hours: text, durations: text, logo: text,
    calendar: text, approval: text, 'access-code': text, 'invites-from': text,
  } }).values;
} catch (e) { fail(e.message); }

/** Validate settings exactly as the server will, without the server's environment overrides. */
const validate = (file) => loadConfig({ CONFIG_FILE: file, CALENDAR_URL_FILE: feedFile });

if (opts.check) check(); else setup();

function setup() {
  const config = JSON.parse(fs.readFileSync(fs.existsSync(configFile) ? configFile : example, 'utf8'));
  const none = (v) => (/^none$/i.test(v) ? '' : v);
  for (const k of ['name', 'title', 'timezone', 'hours', 'durations', 'logo']) if (opts[k] !== undefined && !opts[k].trim()) fail(`--${k} is empty`);

  if (opts.name) { config.hostName = opts.name.trim(); if (!opts.title) config.title = `Book time with ${config.hostName}`; }
  if (opts.title) config.title = opts.title.trim();
  if (opts.timezone) config.timezone = opts.timezone;
  if (opts.hours) config.hours = opts.hours;
  if (opts.durations) config.durations = opts.durations.split(',').map(Number);
  if (opts.calendar !== undefined) {
    if (!['ical', 'agent', 'none'].includes(opts.calendar)) fail('--calendar must be ical, agent or none');
    config.calendar = opts.calendar;
  }
  if (opts.approval !== undefined) {
    if (!/^(yes|no)$/i.test(opts.approval)) fail('--approval must be yes or no');
    config.requireApproval = /^yes$/i.test(opts.approval);
  }
  if (opts['access-code'] !== undefined) config.accessCode = none(opts['access-code']);
  if (opts['invites-from'] !== undefined) config.invitesFrom = none(opts['invites-from']);

  let logo;
  if (opts.logo !== undefined && !none(opts.logo)) config.logo = '';
  else if (opts.logo !== undefined) {
    const from = path.resolve(opts.logo.replace(/^~(?=[\\/])/, os.homedir()));
    const ext = path.extname(from).toLowerCase();
    if (!LOGO_TYPES.includes(ext)) fail(`--logo must be one of ${LOGO_TYPES.join(', ')}, or none`);
    if (!fs.existsSync(from) || !fs.statSync(from).isFile()) fail(`logo not found: ${from}`);
    if (fs.statSync(from).size > 1024 * 1024) fail('the logo is over 1 MB; use a smaller file');
    logo = { from, to: path.join(dir, `logo${ext}`) };
    config.logo = path.relative(APP_ROOT, logo.to).replaceAll('\\', '/');
  }

  // Check everything before writing anything.
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'book-setup-')), 'booking.json');
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...config, agentTokenFile: '', agentTokenHash: '', ...(logo ? { logo: logo.from } : {}) }));
    validate(tmp);
  } catch (e) { fail(`Nothing was changed. ${e.message}`); } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }

  if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  if (token.length < 24) fail('Existing agent token is too short; replace it before deploying.');
  if (logo) {
    const bytes = fs.readFileSync(logo.from);
    for (const ext of LOGO_TYPES) fs.rmSync(path.join(dir, `logo${ext}`), { force: true });
    fs.writeFileSync(logo.to, bytes);
  }
  config.agentTokenHash = crypto.createHash('sha256').update(token).digest('hex');
  delete config.agentToken;
  config.agentTokenFile = '';
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
  console.log('Settings saved to config/booking.json. The private token stays in config/agent-token; the image receives only its SHA-256 hash.');
  console.log('Next: node tools/setup.mjs --check');
}

function check() {
  if (!fs.existsSync(configFile)) fail('NOT READY: no config/booking.json yet. Run setup with the host\'s answers.');
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const todo = [];
  let c;
  try { c = validate(configFile); } catch (e) { fail(`NOT READY: ${e.message}`); }
  if (!raw.hostName || raw.hostName === PLACEHOLDER) todo.push('name: whose page is this? (--name)');
  if (raw.logo === undefined) todo.push('logo: a file, or none? (--logo)');
  if (raw.calendar === undefined) todo.push('calendar: ical, agent or none? (--calendar)');
  if (raw.requireApproval === undefined) todo.push('approval: confirm each request, yes or no? (--approval)');
  if (raw.calendar === 'ical' && !c.calendarUrls.length) todo.push('calendar address: the host runs "node tools/calendar.mjs" and pastes it there, or sets CALENDAR_URL on the server');
  if (!raw.agentTokenHash) todo.push('agent token: run node tools/setup.mjs');

  const calendar = { ical: 'read from a private iCal address', agent: 'busy times published by an agent; booking stays paused until the first publish', none: 'no calendar; weekly hours are always offered, minus times booked here' };
  const rows = {
    Name: raw.hostName, Title: c.title, Logo: raw.logo === undefined ? 'not decided' : c.logo ? raw.logo : 'none (shows the name)',
    Calendar: calendar[raw.calendar] || 'not decided',
    Approval: raw.requireApproval === undefined ? 'not decided' : c.requireApproval ? 'you confirm each request' : 'a picked time is booked at once',
    Hours: `${c.hours} (${c.timezone})`, Lengths: `${c.durations.join(', ')} min`, 'Access code': c.accessCode ? 'on' : 'off',
  };
  for (const [k, v] of Object.entries(rows)) console.log(`${(k + ':').padEnd(13)}${v}`);
  if (todo.length) { console.log(`\nNOT READY to deploy:\n- ${todo.join('\n- ')}`); process.exitCode = 1; } else console.log('\nREADY to deploy.');
}
