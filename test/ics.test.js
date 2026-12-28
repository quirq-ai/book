import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, busyFromIcs } from '../src/ics.js';

// Shaped like Google Calendar's "Secret address in iCal format": CRLF lines, folding, VTIMEZONE, attendees.
const fold = (line) => line.length <= 75 ? line : line.slice(0, 75) + '\r\n ' + fold(line.slice(75));
const cal = (...events) => [
  'BEGIN:VCALENDAR', 'PRODID:-//Google Inc//Google Calendar 70.9054//EN', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
  'X-WR-CALNAME:suraj@quirq.ai', 'X-WR-TIMEZONE:America/New_York',
  'BEGIN:VTIMEZONE', 'TZID:America/New_York', 'X-LIC-LOCATION:America/New_York',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'TZNAME:EDT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'TZNAME:EST', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE',
  ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'DTSTAMP:20261203T090000Z', 'SEQUENCE:0', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P0DT0H10M0S', 'DESCRIPTION:This is an event reminder', 'END:VALARM', 'END:VEVENT']),
  'END:VCALENDAR', '',
].map(fold).join('\r\n');
const me = (partstat) => `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=${partstat};CN=suraj@quirq.ai;X-NUM-GUESTS=0:mailto:suraj@quirq.ai`;
const other = 'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Ada Lovelace;X-NUM-GUESTS=0:mailto:ada@example.com';
const iso = (b) => b.map(([s, e]) => [new Date(s).toISOString(), new Date(e).toISOString()]);
const window = { from: '2026-11-25T00:00:00Z', to: '2027-04-01T00:00:00Z', fallbackTz: 'UTC' };

test('single events: UTC times, folded lines, free / cancelled / declined ones skipped', () => {
  const text = cal(
    ['DTSTART:20261204T150000Z', 'DTEND:20261204T160000Z', 'UID:a1@google.com', me('ACCEPTED'), other, 'STATUS:CONFIRMED', 'SUMMARY:' + 'Very long title '.repeat(10), 'TRANSP:OPAQUE'],
    ['DTSTART:20261204T170000Z', 'DTEND:20261204T180000Z', 'UID:a2@google.com', 'STATUS:CONFIRMED', 'SUMMARY:Focus (shown as free)', 'TRANSP:TRANSPARENT'],
    ['DTSTART:20261204T190000Z', 'DTEND:20261204T200000Z', 'UID:a3@google.com', 'STATUS:CANCELLED', 'SUMMARY:Cancelled', 'TRANSP:OPAQUE'],
    ['DTSTART:20261204T210000Z', 'DTEND:20261204T220000Z', 'UID:a4@google.com', me('DECLINED'), other, 'STATUS:CONFIRMED', 'SUMMARY:Declined', 'TRANSP:OPAQUE'],
    ['DTSTART:20261205T210000Z', 'DTEND:20261205T220000Z', 'UID:a5@google.com', me('NEEDS-ACTION'), other, 'STATUS:CONFIRMED', 'SUMMARY:Not answered yet', 'TRANSP:OPAQUE'],
    ['DTSTART:20261205T230000Z', 'DTEND:20261205T233000Z', 'UID:a6@google.com', me('TENTATIVE'), 'STATUS:TENTATIVE', 'SUMMARY:Maybe', 'TRANSP:OPAQUE'],
  );
  const p = parseIcs(text);
  assert.equal(p.events.length, 6);
  assert.equal(p.timezone, 'America/New_York');
  assert.deepEqual(iso(busyFromIcs(text, window).busy), [
    ['2026-12-04T15:00:00.000Z', '2026-12-04T16:00:00.000Z'],
    ['2026-12-05T21:00:00.000Z', '2026-12-05T22:00:00.000Z'],
    ['2026-12-05T23:00:00.000Z', '2026-12-05T23:30:00.000Z'],
  ]);
});

test('weekly meeting keeps its local time across DST, with a skipped week, a moved week and a cancelled week', () => {
  const text = cal(
    ['DTSTART;TZID=America/New_York:20261030T100000', 'DTEND;TZID=America/New_York:20261030T103000',
      'RRULE:FREQ=WEEKLY;WKST=SU;UNTIL=20270130T045959Z;BYDAY=FR',
      'EXDATE;TZID=America/New_York:20261127T100000', 'UID:weekly@google.com', 'STATUS:CONFIRMED', 'SUMMARY:1:1', 'TRANSP:OPAQUE'],
    // Dec 4 moved to 14:00
    ['DTSTART;TZID=America/New_York:20261204T140000', 'DTEND;TZID=America/New_York:20261204T143000',
      'RECURRENCE-ID;TZID=America/New_York:20261204T100000', 'UID:weekly@google.com', 'STATUS:CONFIRMED', 'SUMMARY:1:1 (moved)', 'TRANSP:OPAQUE'],
    // Dec 11 cancelled
    ['DTSTART;TZID=America/New_York:20261211T100000', 'DTEND;TZID=America/New_York:20261211T103000',
      'RECURRENCE-ID;TZID=America/New_York:20261211T100000', 'UID:weekly@google.com', 'STATUS:CANCELLED', 'SUMMARY:1:1', 'TRANSP:OPAQUE'],
  );
  const got = iso(busyFromIcs(text, window).busy).map(([s]) => s);
  assert.deepEqual(got, [
    // Nov 27 skipped (EXDATE); after Nov 1 the clock is EST, so 10:00 is 15:00Z
    '2026-12-04T19:00:00.000Z', // moved to 14:00 EST
    '2026-12-18T15:00:00.000Z', '2026-12-25T15:00:00.000Z', '2027-01-01T15:00:00.000Z',
    '2027-01-08T15:00:00.000Z', '2027-01-15T15:00:00.000Z', '2027-01-22T15:00:00.000Z', '2027-01-29T15:00:00.000Z',
  ]);
  // Across the March DST change the meeting stays at 10:00 local
  const dst = busyFromIcs(cal(['DTSTART;TZID=America/New_York:20270301T100000', 'DTEND;TZID=America/New_York:20270301T110000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3', 'UID:w2@google.com', 'TRANSP:OPAQUE']), window).busy;
  assert.deepEqual(iso(dst), [
    ['2027-03-01T15:00:00.000Z', '2027-03-01T16:00:00.000Z'],
    ['2027-03-08T15:00:00.000Z', '2027-03-08T16:00:00.000Z'],
    ['2027-03-15T14:00:00.000Z', '2027-03-15T15:00:00.000Z'],
  ]);
});

test('daily, weekdays, monthly by weekday and by date, COUNT and an old series', () => {
  const w = { from: '2026-12-01T00:00:00Z', to: '2026-12-15T00:00:00Z', fallbackTz: 'UTC' };
  // Standup every weekday since 2019, 09:30-09:45 Kolkata time
  const standup = busyFromIcs(cal(['DTSTART;TZID=Asia/Kolkata:20190107T093000', 'DTEND;TZID=Asia/Kolkata:20190107T094500',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'UID:s@google.com', 'TRANSP:OPAQUE']), w).busy;
  assert.equal(standup.length, 10);
  assert.equal(new Date(standup[0][0]).toISOString(), '2026-12-01T04:00:00.000Z');
  // Every second day, 5 times
  const daily = busyFromIcs(cal(['DTSTART:20261201T120000Z', 'DTEND:20261201T130000Z', 'RRULE:FREQ=DAILY;INTERVAL=2;COUNT=5', 'UID:d@google.com']), w).busy;
  assert.deepEqual(iso(daily).map(([s]) => s.slice(0, 10)), ['2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07', '2026-12-09']);
  // COUNT reached long before the window: nothing
  assert.equal(busyFromIcs(cal(['DTSTART:20200101T120000Z', 'DTEND:20200101T130000Z', 'RRULE:FREQ=DAILY;COUNT=30', 'UID:old@google.com']), w).busy.length, 0);
  // First Monday of the month, and the 10th of each month
  const monthly = busyFromIcs(cal(
    ['DTSTART;TZID=America/New_York:20260105T090000', 'DTEND;TZID=America/New_York:20260105T100000', 'RRULE:FREQ=MONTHLY;BYDAY=1MO', 'UID:m1@google.com'],
    ['DTSTART;TZID=America/New_York:20260110T090000', 'DTEND;TZID=America/New_York:20260110T100000', 'RRULE:FREQ=MONTHLY', 'UID:m2@google.com'],
    ['DTSTART;TZID=America/New_York:20260130T090000', 'DTEND;TZID=America/New_York:20260130T100000', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR', 'UID:m3@google.com'],
  ), { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' }).busy;
  assert.deepEqual(iso(monthly).map(([s]) => s), ['2026-12-07T14:00:00.000Z', '2026-12-10T14:00:00.000Z', '2026-12-25T14:00:00.000Z']);
});

test('all-day events: busy for the whole local day only when marked busy', () => {
  const text = cal(
    ['DTSTART;VALUE=DATE:20261207', 'DTEND;VALUE=DATE:20261209', 'UID:trip@google.com', 'SUMMARY:Offsite', 'TRANSP:OPAQUE'],
    ['DTSTART;VALUE=DATE:20261210', 'DTEND;VALUE=DATE:20261211', 'UID:bday@google.com', 'SUMMARY:Birthday', 'TRANSP:TRANSPARENT'],
    ['DTSTART;VALUE=DATE:20261214', 'UID:yearly@google.com', 'RRULE:FREQ=YEARLY', 'TRANSP:OPAQUE'],
  );
  assert.deepEqual(iso(busyFromIcs(text, { from: '2026-12-01T00:00:00Z', to: '2026-12-20T00:00:00Z' }).busy), [
    ['2026-12-07T05:00:00.000Z', '2026-12-09T05:00:00.000Z'], // the calendar's zone is New York
    ['2026-12-14T05:00:00.000Z', '2026-12-15T05:00:00.000Z'],
  ]);
});

test('oddities: Outlook zone names, DURATION, no end, LF-only lines, and a non-calendar body', () => {
  const text = cal(
    ['DTSTART;TZID="Eastern Standard Time":20261204T100000', 'DTEND;TZID="Eastern Standard Time":20261204T110000', 'UID:o@x'],
    ['DTSTART;TZID=India Standard Time:20261204T100000', 'DURATION:PT45M', 'UID:p@x'],
    ['DTSTART:20261204T120000Z', 'UID:zero@x'],
  ).replace(/\r\n/g, '\n');
  assert.deepEqual(iso(busyFromIcs(text, window).busy), [
    ['2026-12-04T04:30:00.000Z', '2026-12-04T05:15:00.000Z'],
    ['2026-12-04T15:00:00.000Z', '2026-12-04T16:00:00.000Z'],
  ]);
  assert.throws(() => parseIcs('<html>Sign in</html>'), /not an iCalendar/);
});
