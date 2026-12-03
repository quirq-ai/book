// Busy times from an iCalendar (.ics) feed, such as Google Calendar's "Secret address in iCal format".
// No dependencies: unfolds lines, reads VEVENTs, expands RRULE / RDATE / EXDATE and moved or cancelled
// instances (RECURRENCE-ID), and skips events marked free (TRANSP:TRANSPARENT), cancelled, or declined.
import { isValidTimeZone, zonedParts, zonedToUtc } from './tz.js';

const DAY = 86400000;
const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

// Zone names Outlook and Exchange write instead of IANA names (the common ones).
const WINDOWS_ZONES = {
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles',
  'US Mountain Standard Time': 'America/Phoenix', 'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Bucharest',
  'Russian Standard Time': 'Europe/Moscow', 'Arabian Standard Time': 'Asia/Dubai', 'Arab Standard Time': 'Asia/Riyadh',
  'Israel Standard Time': 'Asia/Jerusalem', 'Turkey Standard Time': 'Europe/Istanbul',
  'India Standard Time': 'Asia/Kolkata', 'Sri Lanka Standard Time': 'Asia/Colombo', 'Nepal Standard Time': 'Asia/Kathmandu',
  'Pakistan Standard Time': 'Asia/Karachi', 'Bangladesh Standard Time': 'Asia/Dhaka', 'SE Asia Standard Time': 'Asia/Bangkok',
  'Singapore Standard Time': 'Asia/Singapore', 'China Standard Time': 'Asia/Shanghai', 'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul', 'AUS Eastern Standard Time': 'Australia/Sydney',
  'E. Australia Standard Time': 'Australia/Brisbane', 'W. Australia Standard Time': 'Australia/Perth',
  'New Zealand Standard Time': 'Pacific/Auckland', 'South Africa Standard Time': 'Africa/Johannesburg',
  'E. South America Standard Time': 'America/Sao_Paulo', 'SA Pacific Standard Time': 'America/Bogota',
  'Central Standard Time (Mexico)': 'America/Mexico_City', 'UTC': 'UTC', 'Coordinated Universal Time': 'UTC',
};

function zoneName(tzid, fallback) {
  if (!tzid) return fallback;
  let z = tzid.replace(/^"|"$/g, '').replace(/^\/[^/]*\/[^/]*\//, ''); // strip "/mozilla.org/20050126_1/" style prefixes
  if (WINDOWS_ZONES[z]) z = WINDOWS_ZONES[z];
  return isValidTimeZone(z) ? z : fallback;
}

/** Split into content lines, undoing RFC 5545 line folding. */
function unfold(text) {
  const out = [];
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && out.length) out[out.length - 1] += raw.slice(1);
    else if (raw.trim()) out.push(raw);
  }
  return out;
}

/** "DTSTART;TZID=America/New_York:20261203T100000" -> { name, params, value } */
function parseLine(line) {
  let i = 0, inQuote = false;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ':' && !inQuote) break;
  }
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts = head.match(/(?:[^;"]|"[^"]*")+/g) || [''];
  const params = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: parts[0].toUpperCase(), params, value };
}

/** One date or date-time value -> { y, m, d, h, mi, s, kind: 'date' | 'utc' | 'zoned', tz } */
function parseDateValue(value, params, defaultTz) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(value).trim());
  if (!m) return null;
  const v = { y: +m[1], m: +m[2], d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0), s: +(m[6] || 0) };
  if (!m[4] || params?.VALUE === 'DATE') return { ...v, h: 0, mi: 0, s: 0, kind: 'date', tz: defaultTz };
  if (m[7]) return { ...v, kind: 'utc', tz: 'UTC' };
  return { ...v, kind: 'zoned', tz: zoneName(params?.TZID, defaultTz) };
}

function wallToMs(tz, y, m, d, h, mi, s) {
  if (tz === 'UTC') return Date.UTC(y, m - 1, d, h, mi, s);
  return zonedToUtc(tz, y, m, d, h, mi).getTime() + s * 1000;
}
const toMs = (v) => wallToMs(v.tz, v.y, v.m, v.d, v.h, v.mi, v.s);

/** "PT1H30M", "P1D", "-P1W" -> milliseconds */
function parseDuration(s) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(s).trim());
  if (!m) return null;
  const ms = ((+(m[2] || 0) * 7 + +(m[3] || 0)) * 24 * 3600 + +(m[4] || 0) * 3600 + +(m[5] || 0) * 60 + +(m[6] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

function parseRrule(value) {
  const r = {};
  for (const part of value.split(';')) {
    const [k, v] = part.split('=');
    if (k && v !== undefined) r[k.toUpperCase()] = v;
  }
  const list = (k) => (r[k] ? r[k].split(',').map((x) => x.trim()).filter(Boolean) : null);
  return {
    freq: r.FREQ, interval: Math.max(1, +r.INTERVAL || 1), count: r.COUNT ? +r.COUNT : null, until: r.UNTIL || null,
    byday: list('BYDAY')?.map((x) => { const mm = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(x); return mm ? { n: mm[1] ? +mm[1] : 0, wd: WD[mm[2].toUpperCase()] } : null; }).filter(Boolean) || null,
    bymonthday: list('BYMONTHDAY')?.map(Number).filter((n) => n && Math.abs(n) <= 31) || null,
    bymonth: list('BYMONTH')?.map(Number).filter((n) => n >= 1 && n <= 12) || null,
    bysetpos: list('BYSETPOS')?.map(Number).filter(Boolean) || null,
    wkst: WD[(r.WKST || 'MO').toUpperCase()] ?? 1,
    unsupported: Boolean(r.BYYEARDAY || r.BYWEEKNO || r.BYHOUR || r.BYMINUTE || r.BYSECOND),
  };
}

// Civil-day helpers on day numbers (days since 1970-01-01, which was a Thursday).
const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
const fromDayNum = (n) => { const t = new Date(n * DAY); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
const weekday = (n) => ((n % 7) + 7 + 4) % 7;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Day numbers in month y-m picked by BYMONTHDAY and/or BYDAY (with ordinals), or `fallbackDay` when neither is set. */
function monthDays(y, m, rule, fallbackDay) {
  const len = daysInMonth(y, m), first = dayNum(y, m, 1);
  let days = null;
  if (rule.bymonthday) days = new Set(rule.bymonthday.map((n) => (n > 0 ? n : len + n + 1)).filter((d) => d >= 1 && d <= len).map((d) => first + d - 1));
  if (rule.byday) {
    const picked = new Set();
    for (const { n, wd } of rule.byday) {
      const all = [];
      for (let d = 0; d < len; d++) if (weekday(first + d) === wd) all.push(first + d);
      if (!n) all.forEach((x) => picked.add(x));
      else { const x = n > 0 ? all[n - 1] : all[all.length + n]; if (x !== undefined) picked.add(x); }
    }
    days = days ? new Set([...days].filter((x) => picked.has(x))) : picked;
  }
  if (!days) days = fallbackDay <= len ? new Set([first + fallbackDay - 1]) : new Set();
  return [...days];
}

function applySetpos(list, setpos) {
  if (!setpos) return list;
  const sorted = [...list].sort((a, b) => a - b), out = [];
  for (const p of setpos) { const x = p > 0 ? sorted[p - 1] : sorted[sorted.length + p]; if (x !== undefined) out.push(x); }
  return out;
}

/**
 * Start instants (ms) of a recurring event from dtstart until `endMs`, honouring COUNT and UNTIL.
 * Expanded on the wall clock of the event's own zone, so a 10:00 meeting stays at 10:00 across DST.
 */
function expandRrule(start, rule, fromMs, endMs, maxInstances = 20000) {
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq) || rule.unsupported) return [toMs(start)];
  const tz = start.tz;
  const startDay = dayNum(start.y, start.m, start.d);
  const startMs = toMs(start);
  let untilMs = Infinity;
  if (rule.until) {
    const u = parseDateValue(rule.until, {}, tz);
    if (u) untilMs = u.kind === 'date' ? wallToMs(tz, u.y, u.m, u.d, 23, 59, 59) : toMs(u);
  }
  const at = (n) => { const c = fromDayNum(n); return wallToMs(tz, c.y, c.m, c.d, start.h, start.mi, start.s); };
  const monthOk = (n) => !rule.bymonth || rule.bymonth.includes(fromDayNum(n).m);
  const out = [];
  let produced = 0;
  for (let period = 0; period < 100000; period++) {
    let days;
    if (rule.freq === 'DAILY') {
      const n = startDay + period * rule.interval;
      days = [n].filter((x) => monthOk(x)
        && (!rule.bymonthday || monthDays(fromDayNum(x).y, fromDayNum(x).m, { bymonthday: rule.bymonthday }, 0).includes(x))
        && (!rule.byday || rule.byday.some((b) => b.wd === weekday(x))));
    } else if (rule.freq === 'WEEKLY') {
      const weekStart = startDay - ((weekday(startDay) - rule.wkst + 7) % 7) + period * rule.interval * 7;
      const wds = rule.byday ? rule.byday.map((b) => b.wd) : [weekday(startDay)];
      days = wds.map((wd) => weekStart + ((wd - rule.wkst + 7) % 7)).filter(monthOk);
    } else if (rule.freq === 'MONTHLY') {
      const mIndex = start.m - 1 + period * rule.interval;
      const y = start.y + Math.floor(mIndex / 12), m = (mIndex % 12) + 1;
      days = (!rule.bymonth || rule.bymonth.includes(m)) ? monthDays(y, m, rule, start.d) : [];
    } else {
      const y = start.y + period * rule.interval;
      const months = rule.bymonth || [start.m];
      days = months.flatMap((m) => monthDays(y, m, rule.byday || rule.bymonthday ? rule : { ...rule, bymonthday: null, byday: null }, start.d));
    }
    days = applySetpos([...new Set(days)], rule.bysetpos).sort((a, b) => a - b);
    let pastEnd = false;
    for (const n of days) {
      if (n < startDay) continue;
      // Days well before the window only count toward COUNT; skip the zone maths for them.
      if (n > startDay + 1 && (n + 2) * DAY < fromMs) {
        if ((n - 2) * DAY > untilMs) { pastEnd = true; break; }
        produced++;
        if (rule.count && produced >= rule.count) return out;
        continue;
      }
      const t = at(n);
      if (t < startMs) continue;
      if (t > untilMs || t >= endMs) { pastEnd = true; break; }
      out.push(t);
      produced++;
      if ((rule.count && produced >= rule.count) || out.length >= maxInstances) return out;
    }
    if (pastEnd) break;
    // Stop once the period itself starts after the window, even if it produced nothing.
    const periodStartDay = rule.freq === 'DAILY' ? startDay + period * rule.interval
      : rule.freq === 'WEEKLY' ? startDay + period * rule.interval * 7
        : rule.freq === 'MONTHLY' ? dayNum(start.y + Math.floor((start.m - 1 + period * rule.interval) / 12), ((start.m - 1 + period * rule.interval) % 12) + 1, 1)
          : dayNum(start.y + period * rule.interval, 1, 1);
    if (periodStartDay * DAY - 2 * DAY > endMs || periodStartDay * DAY - 2 * DAY > untilMs) break;
  }
  return out;
}

/** Read the calendar: { name, timezone, events: [...] } */
export function parseIcs(text, fallbackTz = 'UTC') {
  const lines = unfold(text);
  if (!lines.length || !/^BEGIN:VCALENDAR$/i.test(lines[0].trim())) throw new Error('not an iCalendar feed');
  const cal = { name: null, timezone: null };
  const raw = [];
  const stack = [];
  let ev = null;
  for (const line of lines) {
    const { name, params, value } = parseLine(line);
    if (name === 'BEGIN') { stack.push(value.toUpperCase()); if (value.toUpperCase() === 'VEVENT' && stack.length === 2) ev = { props: [] }; continue; }
    if (name === 'END') {
      const what = stack.pop();
      if (what === 'VEVENT' && ev && stack.length === 1) { raw.push(ev); ev = null; }
      continue;
    }
    if (stack.length === 1) {
      if (name === 'X-WR-TIMEZONE') cal.timezone = value.trim();
      if (name === 'X-WR-CALNAME') cal.name = value.trim();
    } else if (ev && stack.length === 2) ev.props.push({ name, params, value });
  }
  const tz = zoneName(cal.timezone, fallbackTz);
  const events = raw.map(({ props }) => {
    const one = (n) => props.find((p) => p.name === n);
    const all = (n) => props.filter((p) => p.name === n);
    const dt = (p) => (p ? parseDateValue(p.value, p.params, tz) : null);
    const dates = (n) => all(n).flatMap((p) => p.value.split(',').map((v) => parseDateValue(v, p.params, tz)).filter(Boolean));
    return {
      uid: one('UID')?.value || null,
      start: dt(one('DTSTART')),
      end: dt(one('DTEND')),
      duration: one('DURATION') ? parseDuration(one('DURATION').value) : null,
      rrule: one('RRULE') ? parseRrule(one('RRULE').value) : null,
      rdates: dates('RDATE'),
      exdates: dates('EXDATE'),
      recurrenceId: dt(one('RECURRENCE-ID')),
      status: (one('STATUS')?.value || '').toUpperCase(),
      transparent: (one('TRANSP')?.value || '').toUpperCase() === 'TRANSPARENT',
      attendees: all('ATTENDEE').map((p) => ({ email: p.value.replace(/^mailto:/i, '').trim().toLowerCase(), partstat: (p.params.PARTSTAT || '').toUpperCase() })),
    };
  }).filter((e) => e.start);
  return { name: cal.name, timezone: tz, events };
}

/** Length of one instance in ms, and its end for a given start (all-day events end on a later date, not after 24 h). */
function lengthOf(e) {
  if (e.end) {
    if (e.start.kind === 'date') return { days: Math.max(1, dayNum(e.end.y, e.end.m, e.end.d) - dayNum(e.start.y, e.start.m, e.start.d)) };
    return { ms: toMs(e.end) - toMs(e.start) };
  }
  if (e.duration !== null) return e.start.kind === 'date' && e.duration % DAY === 0 ? { days: Math.max(1, e.duration / DAY) } : { ms: e.duration };
  return e.start.kind === 'date' ? { days: 1 } : { ms: 0 };
}
function endFor(startMs, e, len) {
  if (len.days) {
    const p = zonedParts(e.start.tz, new Date(startMs));
    const c = fromDayNum(dayNum(p.y, p.m, p.d) + len.days);
    return wallToMs(e.start.tz, c.y, c.m, c.d, 0, 0, 0);
  }
  return startMs + len.ms;
}

/**
 * Whose "declined" counts. Google's feed doesn't mark the owner among the attendees, and the owner can appear
 * under another address than the calendar's name (an alias or second domain). So: the configured address(es),
 * the calendar's name when it is an address, and the one address that is on (nearly) every event with guests,
 * which Google always lists the calendar owner on.
 */
export function ownerEmails(cal, owner) {
  const me = new Set(String(owner || '').split(/[\s,]+/).filter(Boolean).map((x) => x.toLowerCase()));
  if (/@/.test(cal.name || '')) me.add(cal.name.toLowerCase());
  const withGuests = cal.events.filter((e) => e.attendees.length);
  if (withGuests.length >= 3) {
    const seen = new Map();
    for (const e of withGuests) for (const email of new Set(e.attendees.map((a) => a.email))) seen.set(email, (seen.get(email) || 0) + 1);
    const top = [...seen.entries()].sort((a, b) => b[1] - a[1]);
    const [best, n] = top[0];
    const tie = top[1] && top[1][1] === n;
    if (n >= withGuests.length * 0.9 && !tie) me.add(best);
  }
  return me;
}

/**
 * Busy intervals [[startMs, endMs]] between fromMs and toMs.
 * owner: the calendar owner's address(es), so events they declined are left out (also found from the feed itself: see ownerEmails).
 */
export function busyFromIcs(text, { from, to, fallbackTz = 'UTC', owner = null } = {}) {
  const cal = parseIcs(text, fallbackTz);
  const fromMs = new Date(from).getTime(), toMs_ = new Date(to).getTime();
  const me = ownerEmails(cal, owner);
  const counts = (e) => e.status !== 'CANCELLED' && !e.transparent
    && !e.attendees.some((a) => me.has(a.email) && a.partstat === 'DECLINED');

  // Moved or cancelled single instances replace the instance they name.
  const overridden = new Map();
  for (const e of cal.events) if (e.recurrenceId && e.uid) {
    if (!overridden.has(e.uid)) overridden.set(e.uid, new Set());
    overridden.get(e.uid).add(toMs(e.recurrenceId));
  }

  const busy = [];
  const add = (s, e) => { if (e > s && e > fromMs && s < toMs_) busy.push([s, e]); };
  for (const e of cal.events) {
    if (!counts(e)) continue;
    const len = lengthOf(e);
    if (!e.rrule && !e.rdates.length) { const s = toMs(e.start); add(s, endFor(s, e, len)); continue; }
    if (e.recurrenceId) { const s = toMs(e.start); add(s, endFor(s, e, len)); continue; }
    const skip = new Set([...e.exdates.map(toMs), ...(overridden.get(e.uid) || [])]);
    const starts = e.rrule ? expandRrule(e.start, e.rrule, fromMs - 7 * DAY, toMs_) : [toMs(e.start)];
    for (const r of e.rdates) starts.push(toMs(r));
    for (const s of new Set(starts)) if (!skip.has(s)) add(s, endFor(s, e, len));
  }
  return { busy: busy.sort((a, b) => a[0] - b[0]), events: cal.events.length, timezone: cal.timezone, name: cal.name };
}
