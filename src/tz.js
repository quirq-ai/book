// Time zone helpers with no dependencies, built on Intl.

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function isValidTimeZone(tz) {
  try { formatter(tz); return true; } catch { return false; }
}

/** Wall-clock parts of an instant in a zone. m is 1-12, wd is 0 (Sun) - 6. */
export function zonedParts(tz, date) {
  const p = {};
  for (const x of formatter(tz).formatToParts(date)) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd: WEEKDAYS[p.weekday] };
}

/** Minutes the zone is ahead of UTC at that instant. */
export function offsetMinutes(tz, date) {
  const p = zonedParts(tz, date);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** The instant at which the wall clock in `tz` reads y-m-d h:mi (m is 1-12). */
export function zonedToUtc(tz, y, m, d, h, mi) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off1 = offsetMinutes(tz, new Date(guess));
  let t = guess - off1 * 60000;
  const off2 = offsetMinutes(tz, new Date(t));
  if (off2 !== off1) t = guess - off2 * 60000;
  return new Date(t);
}
