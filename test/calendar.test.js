import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateKey, validDateKey, monthCells, shiftMonth, groupSlots, timeLabel, shiftDate, startOfWeek, weekDates, weekRows } from '../public/calendar.js';

test('month grid starts on Monday and handles leap years and year boundaries', () => {
  const february = monthCells('2028-02');
  assert.equal(february[0], null);
  assert.equal(february[1], '2028-02-01');
  assert.equal(february.filter(Boolean).length, 29);
  assert.equal(monthCells('2026-11').length, 42);
  assert.equal(monthCells('2026-11')[6], '2026-11-01');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(validDateKey('2026-02-29'), false);
  assert.equal(validDateKey('2028-02-29'), true);
  assert.equal(validDateKey('2026-13-01'), false);
});

test('slots follow the visitor date across midnight, month boundaries, and DST', () => {
  const slots = [{ start: '2026-12-31T23:30:00Z', end: '2027-01-01T00:00:00Z' }];
  assert.deepEqual([...groupSlots(slots, 'Asia/Colombo').keys()], ['2027-01-01']);
  assert.deepEqual([...groupSlots(slots, 'America/New_York').keys()], ['2026-12-31']);
  assert.equal(dateKey('2026-12-03T00:30:00Z', 'America/Los_Angeles'), '2026-12-02');
  assert.equal(timeLabel('2026-03-08T06:30:00Z', 'America/New_York', true), '1:30am');
  assert.equal(timeLabel('2026-03-08T07:30:00Z', 'America/New_York', true), '3:30am');
  assert.equal(timeLabel('2026-12-31T18:30:00Z', 'Asia/Colombo', false), '00:00');
});

test('weeks stay Monday through Sunday across month, year, and leap-day boundaries', () => {
  assert.equal(startOfWeek('2027-01-01'), '2026-12-28');
  assert.deepEqual(weekDates('2027-01-01'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.equal(startOfWeek('2026-12-06'), '2026-11-30');
  assert.equal(shiftDate('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftDate('2028-02-29', 1), '2028-03-01');
});

test('weekly rows keep repeated DST times and assign slots to the visitor week', () => {
  const repeated = [{ start: '2026-11-01T05:30:00Z' }, { start: '2026-11-01T06:30:00Z' }];
  const rows = weekRows(repeated, weekDates('2026-11-01'), 'America/New_York');
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], '01:30');
  assert.deepEqual(rows[0][1].get('2026-11-01'), repeated);
  const monday = { start: '2026-12-06T23:30:00Z' };
  assert.equal(weekRows([monday], weekDates('2026-12-06'), 'Asia/Colombo').length, 0);
  assert.deepEqual(weekRows([monday], weekDates('2026-12-07'), 'Asia/Colombo')[0][1].get('2026-12-07'), [monday]);
});
