import { zonedParts, zonedToUtc } from './tz.js';

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseClock(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`bad time "${s}"`);
  const v = +m[1] * 60 + +m[2];
  if (+m[2] > 59 || v > 24 * 60) throw new Error(`bad time "${s}"`);
  return v;
}

/**
 * "mon-fri 10:00-13:00,14:00-19:00; sat 11:00-14:00"
 * -> array of 7 (Sun..Sat) lists of [startMin, endMin].
 */
export function parseHours(spec) {
  const week = Array.from({ length: 7 }, () => []);
  for (const part of String(spec).split(';').map((x) => x.trim()).filter(Boolean)) {
    const [daysPart, ...rest] = part.split(/\s+/);
    const windows = rest.join('').split(',').filter(Boolean);
    if (!windows.length) throw new Error(`no hours in "${part}"`);
    const days = new Set();
    for (const token of daysPart.toLowerCase().split(',')) {
      const [a, b] = token.split('-');
      const ia = DAY_NAMES.indexOf(a.slice(0, 3));
      const ib = b ? DAY_NAMES.indexOf(b.slice(0, 3)) : ia;
      if (ia < 0 || ib < 0) throw new Error(`bad day "${token}"`);
      for (let i = ia; ; i = (i + 1) % 7) { days.add(i); if (i === ib) break; }
    }
    for (const w of windows) {
      const [s, e] = w.split('-');
      const sm = parseClock(s), em = parseClock(e);
      if (em <= sm) throw new Error(`window "${w}" ends before it starts`);
      for (const d of days) week[d].push([sm, em]);
    }
  }
  for (const d of week) d.sort((a, b) => a[0] - b[0]);
  return week;
}

/** Merge and sort busy intervals given as {start, end} (Date or ISO). */
export function normalizeBusy(list) {
  const items = list
    .map((b) => [new Date(b.start).getTime(), new Date(b.end).getTime()])
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (last && it[0] <= last[1]) last[1] = Math.max(last[1], it[1]);
    else out.push(it);
  }
  return out;
}

/** Concrete windows [[startMs, endMs]] from the weekly hours, from today to daysAhead. */
export function windowsFromHours(now, rules) {
  const tz = rules.timezone;
  const today = zonedParts(tz, now);
  const out = [];
  for (let i = 0; i <= rules.daysAhead; i++) {
    const cal = new Date(Date.UTC(today.y, today.m - 1, today.d + i));
    const y = cal.getUTCFullYear(), m = cal.getUTCMonth() + 1, d = cal.getUTCDate();
    for (const [ws, we] of rules.week[cal.getUTCDay()]) {
      out.push([
        zonedToUtc(tz, y, m, d, Math.floor(ws / 60), ws % 60).getTime(),
        zonedToUtc(tz, y, m, d, Math.floor(we / 60), we % 60).getTime(),
      ]);
    }
  }
  return out;
}

/** First instant at or after t that falls on the step grid of the local clock (e.g. :00 and :30). */
function alignUp(t, tz, stepMin) {
  const t0 = Math.ceil(t / 60000) * 60000;
  const p = zonedParts(tz, new Date(t0));
  return t0 + ((stepMin - ((p.h * 60 + p.mi) % stepMin)) % stepMin) * 60000;
}

/**
 * Open slots of `durationMin` minutes.
 * rules: { timezone, week (from parseHours), stepMin, bufferMin, minNoticeMin, daysAhead }
 * busy: normalized [[startMs, endMs], ...]
 * open: optional [[startMs, endMs], ...] that replaces the weekly hours
 */
export function computeSlots({ now, rules, busy, durationMin, open = null }) {
  const tz = rules.timezone;
  const nowMs = now.getTime();
  const earliest = nowMs + rules.minNoticeMin * 60000;
  const latest = nowMs + (rules.daysAhead + 1) * 86400000;
  const buf = rules.bufferMin * 60000;
  const dur = durationMin * 60000;
  const live = busy.filter(([, e]) => e + buf > nowMs);
  const windows = (open ? normalizeBusy(open.map(([s, e]) => ({ start: s, end: e }))) : windowsFromHours(now, rules))
    .filter(([s, e]) => e > earliest && s < latest);
  const seen = new Set();
  const out = [];
  for (const [ws, we] of windows) {
    for (let start = alignUp(Math.max(ws, earliest), tz, rules.stepMin); start + dur <= we && start < latest; start += rules.stepMin * 60000) {
      const end = start + dur;
      if (seen.has(start)) continue;
      if (live.some(([bs, be]) => start < be + buf && end + buf > bs)) continue;
      seen.add(start);
      const p = zonedParts(tz, new Date(start));
      const day = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
      out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), day });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

export function slotIsOpen(slots, startIso, durationMin) {
  const t = new Date(startIso).getTime();
  return slots.some((s) => new Date(s.start).getTime() === t &&
    new Date(s.end).getTime() - t === durationMin * 60000);
}
