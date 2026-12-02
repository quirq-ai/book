export function dateKey(value, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
  const part = (name) => parts.find((p) => p.type === name).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function validDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function shiftMonth(month, offset) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function shiftDate(key, offset) {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function startOfWeek(key) {
  const weekday = new Date(`${key}T12:00:00Z`).getUTCDay();
  return shiftDate(key, -((weekday + 6) % 7));
}

export function weekDates(key) {
  const start = startOfWeek(key);
  return Array.from({ length: 7 }, (_, index) => shiftDate(start, index));
}

// Group by wall-clock time, keeping both instants when a DST change repeats an hour.
export function weekRows(slots, dates, timeZone) {
  const rows = new Map();
  for (const slot of slots) {
    const key = dateKey(slot.start, timeZone);
    if (!dates.includes(key)) continue;
    const time = timeLabel(slot.start, timeZone, false);
    if (!rows.has(time)) rows.set(time, new Map());
    const days = rows.get(time);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(slot);
  }
  return [...rows].sort(([a], [b]) => a.localeCompare(b));
}

export function monthCells(month) {
  const [year, number] = month.split('-').map(Number);
  const offset = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
    const day = i - offset + 1;
    return day < 1 || day > count ? null : `${month}-${String(day).padStart(2, '0')}`;
  });
}

export function groupSlots(slots, timeZone) {
  const days = new Map();
  for (const slot of slots) {
    const key = dateKey(slot.start, timeZone);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(slot);
  }
  return days;
}

export function dateLabel(key, options) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${key}T12:00:00Z`));
}

export function timeLabel(value, timeZone, hour12) {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: hour12 ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: hour12 ? 'h12' : 'h23' })
    .format(new Date(value)).replace(/\s/g, '').toLowerCase();
}
