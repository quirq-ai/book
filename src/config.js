// Settings come from config/booking.json, and any of them can be overridden by an env variable.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHours } from './slots.js';
import { isValidTimeZone } from './tz.js';
import { feedUrls, checkFeedUrls } from './calendar-sync.js';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULTS = {
  title: 'Book a meeting',
  hostName: 'me',
  timezone: 'UTC',
  hours: 'mon-fri 10:00-17:00',
  durations: [30],
  stepMin: 30,
  bufferMin: 10,
  minNoticeHours: 12,
  daysAhead: 21,
  staleMinutes: 150,
  invitesFrom: '',
  accessCode: '',
  requireApproval: true,
  calendar: 'auto',
  logo: 'public/quirq-logo.svg',
  agentToken: '',
  agentTokenHash: '',
  agentTokenFile: '',
  maxPendingPerEmail: 2,
  calendarUrl: '',
  calendarUrlFile: 'config/calendar-url',
  calendarEmail: '',
  calendarSyncMinutes: 5,
  trustProxy: true,
  port: 3000,
  dataDir: 'data',
};

const ENV = {
  TITLE: 'title', HOST_NAME: 'hostName', TIMEZONE: 'timezone', HOURS: 'hours', DURATIONS: 'durations',
  STEP_MIN: 'stepMin', BUFFER_MIN: 'bufferMin', MIN_NOTICE_HOURS: 'minNoticeHours', DAYS_AHEAD: 'daysAhead',
  STALE_MINUTES: 'staleMinutes', INVITES_FROM: 'invitesFrom', ACCESS_CODE: 'accessCode',
  AGENT_TOKEN: 'agentToken', AGENT_TOKEN_HASH: 'agentTokenHash', AGENT_TOKEN_FILE: 'agentTokenFile', MAX_PENDING_PER_EMAIL: 'maxPendingPerEmail',
  CALENDAR_URL: 'calendarUrl', CALENDAR_URL_FILE: 'calendarUrlFile', CALENDAR_EMAIL: 'calendarEmail', CALENDAR_SYNC_MINUTES: 'calendarSyncMinutes',
  REQUIRE_APPROVAL: 'requireApproval', CALENDAR: 'calendar', LOGO: 'logo',
  TRUST_PROXY: 'trustProxy', PORT: 'port', DATA_DIR: 'dataDir',
};

/** auto, ical and agent need a current source of busy times; none offers the weekly hours without one. */
export const CALENDARS = ['auto', 'ical', 'agent', 'none'];
export const LOGO_TYPES = ['.svg', '.png', '.jpg', '.jpeg', '.webp'];

const NUMBERS = ['stepMin', 'bufferMin', 'minNoticeHours', 'daysAhead', 'staleMinutes', 'maxPendingPerEmail', 'port', 'calendarSyncMinutes'];

export function loadConfig(env = process.env) {
  const file = path.resolve(APP_ROOT, env.CONFIG_FILE || 'config/booking.json');
  let fromFile = {};
  if (fs.existsSync(file)) fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
  const c = { ...DEFAULTS, ...fromFile };
  for (const [k, key] of Object.entries(ENV)) if (env[k] !== undefined && env[k] !== '') c[key] = env[k];
  for (const k of NUMBERS) c[k] = Number(c[k]);
  if (typeof c.durations === 'string') c.durations = c.durations.split(',').map(Number);
  if (typeof c.trustProxy === 'string') c.trustProxy = c.trustProxy !== 'false' && c.trustProxy !== '0';
  if (!c.agentToken && c.agentTokenFile) {
    const f = path.resolve(APP_ROOT, c.agentTokenFile);
    if (fs.existsSync(f)) c.agentToken = fs.readFileSync(f, 'utf8').trim();
  }

  // The calendar's secret iCal address(es): from calendarUrl, or from a private file (one address per line).
  let feeds = c.calendarUrl;
  if (!feeds && c.calendarUrlFile) {
    const f = path.resolve(APP_ROOT, c.calendarUrlFile);
    if (fs.existsSync(f)) feeds = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  }
  c.calendarUrls = feedUrls(feeds);
  delete c.calendarUrl;

  const problems = [];
  problems.push(...checkFeedUrls(c.calendarUrls));
  if (/^(true|1|yes)$/i.test(String(c.requireApproval))) c.requireApproval = true;
  else if (/^(false|0|no)$/i.test(String(c.requireApproval))) c.requireApproval = false;
  else problems.push('requireApproval must be true or false');
  if (!CALENDARS.includes(c.calendar)) problems.push(`calendar must be one of ${CALENDARS.join(', ')}`);
  if (c.calendar === 'none' && c.calendarUrls.length) problems.push('calendar is "none" but a calendar address is set: remove the address or choose "ical"');
  if (!c.logo || c.logo === 'none') c.logo = '';
  else {
    c.logo = path.resolve(APP_ROOT, c.logo);
    if (!LOGO_TYPES.includes(path.extname(c.logo).toLowerCase())) problems.push(`logo must be one of ${LOGO_TYPES.join(', ')}`);
    else if (!fs.existsSync(c.logo)) problems.push('logo file not found');
  }
  if (c.calendarUrls.length && c.calendarSyncMinutes < 1) problems.push('calendarSyncMinutes must be at least 1');
  if (c.calendarUrls.length && c.calendarSyncMinutes * 2 > c.staleMinutes) problems.push('staleMinutes must be at least twice calendarSyncMinutes');
  if (!isValidTimeZone(c.timezone)) problems.push(`timezone "${c.timezone}" is not a time zone`);
  try { c.week = parseHours(c.hours); } catch (e) { problems.push(`hours: ${e.message}`); }
  if (!c.durations.length || c.durations.some((d) => !Number.isInteger(d) || d < 5 || d > 480)) problems.push('durations must be whole minutes between 5 and 480');
  for (const k of NUMBERS) if (!Number.isFinite(c[k]) || c[k] < 0) problems.push(`${k} must be a number`);
  if (c.stepMin < 5) problems.push('stepMin must be at least 5');
  if (c.agentToken && c.agentToken.length < 24) problems.push('agentToken must be at least 24 characters');
  if (c.agentTokenHash && !/^[a-f0-9]{64}$/.test(c.agentTokenHash)) problems.push('agentTokenHash must be a lowercase SHA-256 hash');
  if (problems.length) throw new Error(`config problems:\n- ${problems.join('\n- ')}`);

  c.dataDir = path.resolve(APP_ROOT, c.dataDir);
  c.configFile = file;
  return c;
}
