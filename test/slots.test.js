import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zonedToUtc, zonedParts, offsetMinutes } from '../src/tz.js';
import { parseHours, computeSlots, normalizeBusy, slotIsOpen } from '../src/slots.js';

test('time zones: Kolkata has no DST, New York does', () => {
  assert.equal(zonedToUtc('Asia/Kolkata', 2026, 12, 3, 10, 0).toISOString(), '2026-12-03T04:30:00.000Z');
  assert.equal(offsetMinutes('America/New_York', new Date('2026-07-01T12:00:00Z')), -240);
  assert.equal(offsetMinutes('America/New_York', new Date('2026-12-01T12:00:00Z')), -300);
  assert.equal(zonedToUtc('America/New_York', 2026, 3, 8, 3, 0).toISOString(), '2026-03-08T07:00:00.000Z');
  const p = zonedParts('Asia/Kolkata', new Date('2026-12-02T18:45:00Z'));
  assert.deepEqual([p.y, p.m, p.d, p.h, p.mi, p.wd], [2026, 12, 3, 0, 15, 4]);
});

test('hours spec', () => {
  const w = parseHours('mon-fri 10:00-13:00,15:00-19:00; sat 11:00-12:30');
  assert.deepEqual(w[1], [[600, 780], [900, 1140]]);
  assert.deepEqual(w[6], [[660, 750]]);
  assert.deepEqual(w[0], []);
  assert.deepEqual(parseHours('fri-mon 09:00-10:00')[0], [[540, 600]]);
  assert.throws(() => parseHours('mon 10:00-09:00'));
  assert.throws(() => parseHours('funday 10:00-11:00'));
});

const rules = { timezone: 'Asia/Kolkata', week: parseHours('mon-fri 10:00-12:00'), stepMin: 30, bufferMin: 15, minNoticeMin: 12 * 60, daysAhead: 7 };

test('slots honour notice, hours, busy time and buffers', () => {
  // Thu 3 Dec 2026, 00:15 IST
  const now = new Date('2026-12-02T18:45:00Z');
  const busy = normalizeBusy([{ start: '2026-12-04T05:00:00Z', end: '2026-12-04T05:30:00Z' }]); // Fri 10:30-11:00 IST
  const s = computeSlots({ now, rules, busy, durationMin: 30 });
  const days = [...new Set(s.map((x) => x.day))];
  assert.deepEqual(days, ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  // Thursday: 12h notice runs to 12:15 IST, past the 10-12 window, so Thursday has nothing
  const fri = s.filter((x) => x.day === '2026-12-04').map((x) => x.start);
  // 10:00 ends 10:30 + 15 buffer clashes, 10:30 busy, 11:00 starts within buffer -> only 11:30
  assert.deepEqual(fri, ['2026-12-04T06:00:00.000Z']);
  assert.ok(slotIsOpen(s, '2026-12-04T06:00:00.000Z', 30));
  assert.ok(!slotIsOpen(s, '2026-12-04T06:00:00.000Z', 60));
});

test('min notice removes early slots', () => {
  const now = new Date('2026-12-02T18:45:00Z');
  const s = computeSlots({ now, rules: { ...rules, minNoticeMin: 36 * 60 }, busy: [], durationMin: 60 });
  // 36h notice runs to Fri 12:15 IST, past Friday's window: the first slot is Mon 10:00 IST
  assert.equal(s[0].start, '2026-12-07T04:30:00.000Z');
});
