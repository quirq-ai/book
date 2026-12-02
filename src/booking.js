// The booking logic. Claude publishes busy times (and optionally open windows) through the agent API,
// peers request slots, and Claude confirms or declines each request after sending the invite.
import { computeSlots, normalizeBusy, slotIsOpen, parseHours } from './slots.js';
import { isValidTimeZone } from './tz.js';

export const STATUS_TEXT = {
  pending: 'waiting for confirmation',
  confirmed: 'confirmed',
  declined: 'declined',
  cancelled: 'cancelled',
  expired: 'expired',
};
const HOLDS = new Set(['pending', 'confirmed']);

export class BookingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function clean(s, max) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function cleanMultiline(s, max) {
  return String(s ?? '').replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
}
const EMAIL = /^[^\s@<>()[\]",;:]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$/i;

function parseIntervals(list, name) {
  if (list === undefined || list === null) return null;
  if (!Array.isArray(list)) throw new BookingError(`${name} must be a list`);
  if (list.length > 5000) throw new BookingError(`${name} has too many entries`);
  return list.map((x, i) => {
    const s = new Date(Array.isArray(x) ? x[0] : x?.start).getTime();
    const e = new Date(Array.isArray(x) ? x[1] : x?.end).getTime();
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new BookingError(`${name}[${i}] needs a start before its end`);
    return [s, e];
  });
}
const iso = ([s, e]) => ({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });

export class Booking {
  constructor({ config, store, log = console, now = () => new Date() }) {
    this.c = config;
    this.store = store;
    this.log = log;
    this.now = now;
    this._lock = Promise.resolve();
  }

  /** Run fn with no other change in between, so two peers can never take the same time. */
  locked(fn) {
    const run = this._lock.then(fn, fn);
    this._lock = run.catch(() => {});
    return run;
  }

  /** Weekly hours in force: the agent's override if it set one, otherwise the config. */
  hoursInForce() {
    const o = this.store.availability?.hours;
    return o ? { timezone: o.timezone, hours: o.hours, week: parseHours(o.hours), source: 'agent' } : { timezone: this.c.timezone, hours: this.c.hours, week: this.c.week, source: 'config' };
  }

  rules() {
    const h = this.hoursInForce();
    return { timezone: h.timezone, week: h.week, stepMin: this.c.stepMin, bufferMin: this.c.bufferMin, minNoticeMin: this.c.minNoticeHours * 60, daysAhead: this.c.daysAhead };
  }

  /** Availability is stale when Claude hasn't published for staleMinutes: then nothing is offered. */
  fresh() {
    const a = this.store.availability;
    if (!a?.updatedAt) return false;
    return this.now().getTime() - new Date(a.updatedAt).getTime() <= this.c.staleMinutes * 60000;
  }

  holds() {
    return this.store.list((r) => HOLDS.has(r.status)).map((r) => [new Date(r.start).getTime(), new Date(r.end).getTime()]);
  }

  checkDuration(d) {
    const n = Number(d);
    if (!this.c.durations.includes(n)) throw new BookingError('That meeting length is not offered.');
    return n;
  }

  slots(duration) {
    const d = this.checkDuration(duration);
    if (!this.fresh()) return [];
    const a = this.store.availability;
    const busy = normalizeBusy([...a.busy, ...this.holds()].map(([s, e]) => ({ start: s, end: e })));
    return computeSlots({ now: this.now(), rules: this.rules(), busy, durationMin: d, open: a.open });
  }

  async book(input) {
    const durationMin = this.checkDuration(input.duration);
    const name = clean(input.name, 80);
    const email = clean(input.email, 254).toLowerCase();
    const topic = clean(input.topic, 120);
    const note = cleanMultiline(input.note, 1000);
    const viewerTz = clean(input.tz, 64);
    if (!name) throw new BookingError('Please give your name.');
    if (!EMAIL.test(email)) throw new BookingError('Please give a valid email address.');
    if (!topic) throw new BookingError('Please say what the meeting is about.');
    const start = new Date(input.start);
    if (Number.isNaN(start.getTime())) throw new BookingError('That time is not valid.');

    return this.locked(() => {
      if (!this.fresh()) throw new BookingError('Booking is paused for a moment while the calendar updates. Please try again shortly.', 503);
      const waiting = this.store.list((r) => r.email === email && r.status === 'pending').length;
      if (waiting >= this.c.maxPendingPerEmail) throw new BookingError('You already have requests waiting. Please wait for an answer on those first.', 429);
      if (!slotIsOpen(this.slots(durationMin), start.toISOString(), durationMin)) throw new BookingError('That time was just taken. Please pick another.', 409);
      const end = new Date(start.getTime() + durationMin * 60000);
      return this.store.add({ name, email, topic, note, viewerTz, durationMin, start: start.toISOString(), end: end.toISOString() });
    });
  }

  find(id, token) {
    const item = this.store.get(String(id));
    if (!item || typeof token !== 'string' || token.length !== item.token.length) return null;
    let diff = 0;
    for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ item.token.charCodeAt(i);
    return diff === 0 ? item : null;
  }

  cancelByPeer(id, token) {
    return this.locked(() => {
      const item = this.find(id, token);
      if (!item) throw new BookingError('Request not found.', 404);
      if (item.status !== 'pending') throw new BookingError(`This request is already ${STATUS_TEXT[item.status]}.`, 409);
      return this.store.update(item.id, { status: 'cancelled', cancelledBy: 'requester' });
    });
  }

  /** Pending requests whose time has passed become expired. */
  expire() {
    return this.locked(() => {
      const now = this.now();
      for (const r of this.store.list((x) => x.status === 'pending' && new Date(x.start) <= now)) this.store.update(r.id, { status: 'expired' });
    });
  }

  // ----- agent API -----

  /**
   * Publish availability. busy: [{start, end}] (required, replaces the last list).
   * open: windows that replace the weekly hours. Leave it out to keep the last ones (past ones drop off), null clears them.
   * hours + timezone: change the weekly hours, e.g. "mon-fri 10:00-13:00,15:00-18:00" in "America/New_York". Kept until changed; hours null goes back to the config.
   */
  publish(body) {
    return this.locked(() => {
      const busy = parseIntervals(body?.busy, 'busy');
      if (!busy) throw new BookingError('busy is required (an empty list is fine)');
      const prev = this.store.availability;
      const nowMs = this.now().getTime();
      const has = (k) => body && Object.prototype.hasOwnProperty.call(body, k);
      let open = has('open') ? parseIntervals(body.open, 'open') : (prev?.open || null);
      if (open) { open = open.filter(([, e]) => e > nowMs); if (!open.length && !has('open')) open = null; }
      let hours = prev?.hours || null;
      if (has('hours')) {
        if (body.hours === null) hours = null;
        else {
          const tz = has('timezone') ? String(body.timezone) : (hours?.timezone || this.c.timezone);
          if (!isValidTimeZone(tz)) throw new BookingError(`timezone "${tz}" is not a time zone`);
          try { parseHours(String(body.hours)); } catch (e) { throw new BookingError(`hours: ${e.message}`); }
          hours = { hours: String(body.hours), timezone: tz };
        }
      } else if (has('timezone') && body.timezone !== null) {
        if (!isValidTimeZone(String(body.timezone))) throw new BookingError(`timezone "${body.timezone}" is not a time zone`);
        hours = { hours: hours?.hours || this.c.hours, timezone: String(body.timezone) };
      }
      const updatedAt = this.now().toISOString();
      this.store.setAvailability({ busy, open, hours, updatedAt, version: (prev?.version || 0) + 1, source: clean(body?.source, 80) || null });
      // Requests that now clash with a busy time, so the agent can deal with them.
      const nb = normalizeBusy(busy.map(([s, e]) => ({ start: s, end: e })));
      const clashes = this.store.list((r) => r.status === 'pending').filter((r) => {
        const s = new Date(r.start).getTime(), e = new Date(r.end).getTime();
        return nb.some(([bs, be]) => s < be && e > bs);
      }).map((r) => r.id);
      const h = this.hoursInForce();
      return { updatedAt, version: this.store.availability.version, busyCount: busy.length, openWindows: open ? open.length : null, hours: h.hours, timezone: h.timezone, hoursFrom: h.source, pendingClashes: clashes };
    });
  }

  state() {
    const a = this.store.availability;
    const count = (st) => this.store.list((r) => r.status === st).length;
    return {
      now: this.now().toISOString(),
      availability: a ? { updatedAt: a.updatedAt, version: a.version, fresh: this.fresh(), busy: a.busy.length, open: a.open ? a.open.length : null } : null,
      hours: (({ hours, timezone, source }) => ({ hours, timezone, from: source }))(this.hoursInForce()),
      staleMinutes: this.c.staleMinutes,
      requests: { pending: count('pending'), confirmed: count('confirmed') },
    };
  }

  availabilityView() {
    const a = this.store.availability;
    return a ? { updatedAt: a.updatedAt, version: a.version, busy: a.busy.map(iso), open: a.open ? a.open.map(iso) : null, hours: this.hoursInForce().hours, timezone: this.hoursInForce().timezone } : null;
  }

  agentView(r) {
    const { token, ...rest } = r;
    return rest;
  }

  agentRequests({ status, since } = {}) {
    const t = since ? new Date(since).getTime() : null;
    return this.store.list((r) => (!status || r.status === status) && (!t || new Date(r.updatedAt).getTime() > t))
      .sort((a, b) => a.start.localeCompare(b.start)).map((r) => this.agentView(r));
  }

  /**
   * action: confirm | decline | cancel.  confirm may move the time (start, end) if the invite went out at another time.
   * Idempotent: repeating the same action returns the request as it is.
   */
  decide(id, body) {
    return this.locked(() => {
      const r = this.store.get(String(id));
      if (!r) throw new BookingError('Request not found.', 404);
      const action = body?.action;
      const want = { confirm: 'confirmed', decline: 'declined', cancel: 'cancelled' }[action];
      if (!want) throw new BookingError('action must be confirm, decline or cancel');
      if (r.status === want) return this.agentView(r);
      const allowed = action === 'cancel' ? ['pending', 'confirmed'] : ['pending'];
      if (!allowed.includes(r.status)) throw new BookingError(`Request is ${r.status}; can't ${action} it.`, 409);
      const patch = { status: want, decidedAt: this.now().toISOString() };
      if (body.message !== undefined) patch.message = clean(body.message, 300);
      if (body.inviteId !== undefined) patch.inviteId = clean(body.inviteId, 200);
      if (action === 'cancel') patch.cancelledBy = 'host';
      if (action === 'confirm' && (body.start || body.end)) {
        const s = new Date(body.start || r.start), e = new Date(body.end || r.end);
        if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) throw new BookingError('start must be before end');
        patch.start = s.toISOString(); patch.end = e.toISOString(); patch.durationMin = Math.round((e - s) / 60000);
      }
      return this.agentView(this.store.update(r.id, patch));
    });
  }

  publicView(item) {
    return { id: item.id, status: item.status, statusText: STATUS_TEXT[item.status], start: item.start, end: item.end, durationMin: item.durationMin, name: item.name, topic: item.topic, message: item.message || null, invitesFrom: this.c.invitesFrom || null };
  }
}
