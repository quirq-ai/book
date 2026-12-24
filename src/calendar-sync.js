// Keeps busy times current by reading the host's calendar feed(s) every few minutes.
// The feed address is a secret: it is never logged, returned by the API, or put in an error message.
import { busyFromIcs } from './ics.js';

const MAX_BYTES = 30 * 1024 * 1024;

/** https:// (or webcal://) feed addresses from a string or list; one per line or comma separated. */
export function feedUrls(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/);
  return list.map((x) => String(x).trim()).filter(Boolean).map((x) => x.replace(/^webcal:\/\//i, 'https://'));
}

export function checkFeedUrls(urls) {
  const problems = [];
  urls.forEach((u, i) => {
    let url;
    try { url = new URL(u); } catch { problems.push(`calendar address ${i + 1} is not a web address`); return; }
    if (url.protocol !== 'https:') problems.push(`calendar address ${i + 1} must start with https://`);
  });
  return problems;
}

/** Fetch one feed. Errors say what went wrong without repeating the address. */
export async function fetchFeed(url, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'text/calendar, */*' }, redirect: 'follow' });
  } catch (e) {
    throw new Error(e?.name === 'TimeoutError' ? 'the calendar did not answer in time' : 'could not reach the calendar');
  }
  if (res.status === 404 || res.status === 401 || res.status === 403) throw new Error(`the calendar refused the address (HTTP ${res.status}); it may have been reset`);
  if (!res.ok) throw new Error(`the calendar answered HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error('the calendar feed is too large');
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('the calendar feed is too large');
  if (!/^\s*BEGIN:VCALENDAR/i.test(text)) throw new Error('the address did not return a calendar (is it the iCal address?)');
  return text;
}

export class CalendarSync {
  constructor({ urls, booking, config, log = console, fetchImpl = fetch, now = () => new Date() }) {
    this.urls = urls;
    this.booking = booking;
    this.c = config;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.running = null;
  }

  /** Read every feed; only if all of them worked, replace the calendar's busy times. */
  syncOnce() {
    if (this.running) return this.running;
    this.running = (async () => {
      const now = this.now();
      const from = new Date(now.getTime() - 2 * 86400000);
      const to = new Date(now.getTime() + (this.c.daysAhead + 3) * 86400000);
      try {
        const busy = [];
        let events = 0;
        for (const url of this.urls) {
          const text = await fetchFeed(url, { fetchImpl: this.fetchImpl });
          const r = busyFromIcs(text, { from, to, fallbackTz: this.c.timezone, owner: this.c.calendarEmail || null });
          busy.push(...r.busy);
          events += r.events;
        }
        const result = await this.booking.setCalendarBusy(busy, { events });
        if (result.newClashes.length) this.log.info(`calendar sync: ${result.newClashes.length} pending request(s) now clash with the calendar`);
        return { ok: true, busy: busy.length, events };
      } catch (e) {
        this.booking.calendarFailed(e.message);
        this.log.error(`calendar sync failed: ${e.message}`);
        return { ok: false, error: e.message };
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  start() {
    this.syncOnce();
    this.timer = setInterval(() => this.syncOnce(), Math.max(1, this.c.calendarSyncMinutes) * 60000);
    this.timer.unref?.();
    return this;
  }

  stop() { clearInterval(this.timer); }
}
