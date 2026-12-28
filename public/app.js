import { dateKey, validDateKey, shiftMonth, monthCells, groupSlots, dateLabel, timeLabel, shiftDate, startOfWeek, weekDates, weekRows } from './calendar.js';
import { showBrand } from './brand.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let cfg, code = params.get('code') || '', duration, slots = [], grouped = new Map();
let chosen = null, day = validDateKey(params.get('date')) ? params.get('date') : null;
let viewMonth, paused = true, loading = false, loadError = '', step = 'pick', requestNumber = 0;
let slotController, hour12 = params.get('timeFormat') !== '24';
let layout = params.get('layout') === 'week_view' ? 'week_view' : 'month_view', viewWeek;
let viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
try {
  const requested = params.get('tz');
  if (requested) { new Intl.DateTimeFormat('en', { timeZone: requested }).format(); viewerTz = requested; }
} catch {}
const formatTime = (value) => timeLabel(value, viewerTz, hour12);

function show(next) {
  step = next;
  $('booking').dataset.step = next;
  $('booking-shell').dataset.step = next;
  $('view-switch').hidden = next !== 'pick';
  for (const name of ['code', 'pick', 'form', 'done']) $('step-' + name).hidden = name !== next;
  $('tz').disabled = next === 'form';
  $('durations').hidden = next === 'form';
  $('duration-summary').hidden = next !== 'form';
  $('chosen-summary').hidden = !chosen || next !== 'form';
}

const submitLabel = () => cfg.requireApproval ? 'Request this time' : 'Book this time';

function syncUrl() {
  const url = new URL(location.href);
  if (day) url.searchParams.set('date', day);
  url.searchParams.set('duration', duration);
  url.searchParams.set('tz', viewerTz);
  url.searchParams.set('timeFormat', hour12 ? '12' : '24');
  url.searchParams.set('layout', layout);
  history.replaceState(null, '', url);
}

async function api(path, init) {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || 'Unable to load this page. Please try again.'), { status: res.status });
  return body;
}

function el(tag, attrs = {}, text) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function dateBounds() {
  return {
    min: dateKey(new Date(), viewerTz),
    max: dateKey(new Date(Date.now() + (cfg.daysAhead + 1) * 86400000), viewerTz),
  };
}

function monthBounds() {
  const bounds = dateBounds();
  return { min: bounds.min.slice(0, 7), max: bounds.max.slice(0, 7) };
}

function renderLayout() {
  $('booking').dataset.layout = layout;
  $('booking-shell').dataset.layout = layout;
  $('week-panel').hidden = layout !== 'week_view';
  $('view-month').setAttribute('aria-pressed', String(layout === 'month_view'));
  $('view-week').setAttribute('aria-pressed', String(layout === 'week_view'));
}

function fillTz() {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [viewerTz, 'UTC'];
  if (!zones.includes(viewerTz)) zones.unshift(viewerTz);
  $('tz').replaceChildren(...zones.map((zone) => {
    const option = el('option', { value: zone }, zone.replace(/_/g, ' '));
    option.selected = zone === viewerTz;
    return option;
  }));
  $('tz').onchange = () => {
    const anchor = (grouped.get(day) || [])[0]?.start;
    viewerTz = $('tz').value;
    grouped = groupSlots(slots, viewerTz);
    day = anchor ? dateKey(anchor, viewerTz) : [...grouped.keys()][0] || dateKey(new Date(), viewerTz);
    viewMonth = day.slice(0, 7);
    viewWeek = startOfWeek(day);
    renderCalendar();
    renderTimes();
    syncUrl();
  };
}

function renderDurations() {
  $('durations').replaceChildren(...cfg.durations.map((length) => {
    const button = el('button', { type: 'button', 'aria-pressed': String(length === duration) }, length + 'm');
    button.onclick = () => {
      if (duration === length) return;
      duration = length;
      chosen = null;
      renderDurations();
      loadSlots();
    };
    return button;
  }));
  $('duration-summary').textContent = duration + ' minutes';
}

async function loadSlots() {
  if (!cfg) { location.reload(); return; }
  const current = ++requestNumber;
  slotController?.abort();
  slotController = new AbortController();
  loading = true;
  loadError = '';
  slots = [];
  grouped = new Map();
  renderCalendar();
  renderTimes();
  $('refresh-times').disabled = true;
  try {
    const query = new URLSearchParams({ duration });
    if (code) query.set('code', code);
    const result = await api('/api/slots?' + query, { signal: slotController.signal });
    if (current !== requestNumber) return;
    slots = result.slots;
    paused = result.paused;
    grouped = groupSlots(slots, viewerTz);
    if (!grouped.has(day) && layout !== 'week_view') {
      const inMonth = [...grouped.keys()].find((key) => key.startsWith(viewMonth));
      day = inMonth || [...grouped.keys()][0] || day || dateKey(new Date(), viewerTz);
      if (grouped.has(day)) viewMonth = day.slice(0, 7);
    }
    if (step === 'code') show('pick');
    syncUrl();
  } catch (error) {
    if (error.name === 'AbortError' || current !== requestNumber) return;
    loadError = error.message;
    if (error.status === 403) {
      $('code-msg').textContent = 'That code was not accepted. Check the code shared with your link.';
      show('code');
      $('code').focus();
    }
  } finally {
    if (current === requestNumber) {
      loading = false;
      $('refresh-times').disabled = false;
      $('code-go').disabled = false;
      renderCalendar();
      renderTimes();
    }
  }
}

function renderCalendar() {
  const bounds = monthBounds();
  viewMonth = viewMonth || (day || dateKey(new Date(), viewerTz)).slice(0, 7);
  viewMonth = viewMonth < bounds.min ? bounds.min : viewMonth > bounds.max ? bounds.max : viewMonth;
  const monthName = dateLabel(viewMonth + '-01', { month: 'long' });
  $('month-label').replaceChildren(document.createTextNode(monthName + ' '), el('span', { class: 'month-year' }, viewMonth.slice(0, 4)));
  $('prev-month').disabled = viewMonth <= bounds.min;
  $('next-month').disabled = viewMonth >= bounds.max;
  const today = dateKey(new Date(), viewerTz);
  $('days').setAttribute('aria-busy', String(loading));
  $('days').replaceChildren(...monthCells(viewMonth).map((key) => {
    if (!key) return el('span', { 'aria-hidden': 'true' });
    const available = !loading && grouped.has(key);
    const selected = available && key === day;
    const label = dateLabel(key, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const button = el('button', {
      type: 'button',
      class: 'calendar-day' + (key === today ? ' today' : ''),
      'data-date': key,
      'aria-label': label + (available ? ', available' : ', unavailable'),
      'aria-pressed': String(selected),
      ...(key === today ? { 'aria-current': 'date' } : {}),
    }, String(Number(key.slice(-2))));
    button.disabled = !available;
    button.onclick = () => {
      day = key;
      viewWeek = startOfWeek(key);
      renderCalendar();
      renderTimes();
      syncUrl();
      $('days').querySelector('[data-date="' + key + '"]')?.focus({ preventScroll: true });
      if (matchMedia('(max-width: 760px)').matches) $('day-label').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    };
    return button;
  }));
  $('calendar-note').textContent = loading ? 'Checking available dates…' : '';
}

$('days').onkeydown = (event) => {
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  const offset = offsets[event.key];
  if (!offset || !event.target.dataset.date) return;
  event.preventDefault();
  const cells = monthCells(viewMonth);
  for (let index = cells.indexOf(event.target.dataset.date) + offset; index >= 0 && index < cells.length; index += offset) {
    const button = $('days').querySelector('[data-date="' + cells[index] + '"]');
    if (button && !button.disabled) { button.focus(); break; }
  }
};

function renderTimes() {
  renderWeek();
  const visibleDay = day && day.startsWith(viewMonth) ? day : null;
  const list = visibleDay ? grouped.get(visibleDay) || [] : [];
  $('day-label').replaceChildren(...(visibleDay ? [
    document.createTextNode(dateLabel(visibleDay, { weekday: 'short' })),
    el('span', { class: 'day-number' }, String(Number(visibleDay.slice(-2)))),
  ] : [document.createTextNode('Select a date')]));
  $('format-12').setAttribute('aria-pressed', String(hour12));
  $('format-24').setAttribute('aria-pressed', String(!hour12));
  $('times').setAttribute('aria-busy', String(loading));
  $('times').replaceChildren(...list.map((slot) => {
    const button = el('button', { type: 'button', class: 'time', 'data-start': slot.start }, formatTime(slot.start));
    button.onclick = () => pick(slot);
    return button;
  }));
  $('times').hidden = !list.length;
  $('empty-times').hidden = !!list.length;
  $('refresh-times').hidden = loading || (!loadError && !paused);
  if (loading) {
    $('empty-title').textContent = 'Checking availability';
    $('pick-msg').textContent = 'Finding a time for your meeting…';
  } else if (loadError) {
    $('empty-title').textContent = 'Unable to load times';
    $('pick-msg').textContent = loadError;
  } else if (paused) {
    $('empty-title').textContent = 'Availability updating';
    $('pick-msg').textContent = 'Booking is paused while the calendar is updated. Please check back shortly.';
  } else if (list.length === 0) {
    $('empty-title').textContent = grouped.size ? 'Choose an available date' : 'No times available';
    $('pick-msg').textContent = grouped.size ? 'Select a highlighted day on the calendar to see its available times.' : 'There are no open times in this booking window. Please check back later.';
  }
}

function renderWeek() {
  if (layout !== 'week_view' || !cfg) return;
  const bounds = dateBounds();
  viewWeek = viewWeek || startOfWeek(day || bounds.min);
  viewWeek = viewWeek < startOfWeek(bounds.min) ? startOfWeek(bounds.min) : viewWeek > startOfWeek(bounds.max) ? startOfWeek(bounds.max) : viewWeek;
  const dates = weekDates(viewWeek);
  const shortDate = (key) => dateLabel(key, { month: 'short', day: 'numeric', ...(dates[0].slice(0, 4) !== dates[6].slice(0, 4) ? { year: 'numeric' } : {}) });
  $('week-label').textContent = shortDate(dates[0]) + ' – ' + shortDate(dates[6]) + (dates[0].slice(0, 4) === dates[6].slice(0, 4) ? ', ' + dates[6].slice(0, 4) : '');
  $('prev-week').disabled = viewWeek <= startOfWeek(bounds.min);
  $('next-week').disabled = viewWeek >= startOfWeek(bounds.max);
  $('week-timezone').textContent = viewerTz.replace(/_/g, ' ');
  $('week-format-12').setAttribute('aria-pressed', String(hour12));
  $('week-format-24').setAttribute('aria-pressed', String(!hour12));
  const heading = el('tr');
  heading.append(el('th', { scope: 'col', class: 'week-axis' }, 'Time'));
  for (const key of dates) {
    const cell = el('th', { scope: 'col', class: 'week-day' + (key === bounds.min ? ' is-today' : '') + (key === day ? ' is-selected' : ''), 'data-date': key });
    cell.append(el('span', { class: 'week-day-name' }, dateLabel(key, { weekday: 'short' })), el('span', { class: 'week-date' }, String(Number(key.slice(-2)))));
    heading.append(cell);
  }
  $('week-head').replaceChildren(heading);
  const rows = weekRows(slots, dates, viewerTz);
  // Keep unavailable intervals visible between the first and last offered time.
  const byTime = new Map(rows);
  if (rows.length) {
    const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    for (let value = minutes(rows[0][0]); value <= minutes(rows.at(-1)[0]); value += 30) {
      const time = String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0');
      if (!byTime.has(time)) byTime.set(time, new Map());
    }
  }
  $('week-body').replaceChildren(...[...byTime].sort(([a], [b]) => a.localeCompare(b)).map(([time, days]) => {
    const row = el('tr');
    row.append(el('th', { scope: 'row', class: 'week-axis' }, timeLabel('2000-01-01T' + time + ':00Z', 'UTC', hour12)));
    for (const key of dates) {
      const cell = el('td', { class: 'week-cell' + (key < bounds.min || key > bounds.max ? ' outside-window' : ''), 'data-date': key });
      const available = days.get(key) || [];
      for (const slot of available) {
        const label = formatTime(slot.start);
        const offset = available.length > 1 ? new Intl.DateTimeFormat('en', { timeZone: viewerTz, timeZoneName: 'shortOffset' }).formatToParts(new Date(slot.start)).find(p => p.type === 'timeZoneName').value : '';
        const button = el('button', { type: 'button', class: 'week-time', 'data-start': slot.start, 'aria-label': dateLabel(key, { weekday: 'long', month: 'long', day: 'numeric' }) + ', ' + label + (offset ? ' ' + offset : '') + ', ' + duration + ' minutes' }, label);
        if (offset) button.append(el('span', { class: 'week-offset' }, offset));
        button.onclick = () => { day = key; viewMonth = key.slice(0, 7); syncUrl(); pick(slot); };
        cell.append(button);
      }
      row.append(cell);
    }
    return row;
  }));
  $('week-scroll').setAttribute('aria-busy', String(loading));
  $('week-empty').hidden = rows.length > 0;
  $('week-empty-title').textContent = loading ? 'Checking availability' : loadError ? 'Unable to load times' : paused ? 'Availability updating' : 'No times this week';
  $('week-empty-message').textContent = loading ? 'Finding a time for your meeting.' : loadError || (paused ? 'Booking is paused while the calendar is updated. Please check back shortly.' : 'Try another week or meeting duration to find an available time.');
  $('week-refresh').hidden = loading || (!paused && !loadError);
  $('week-refresh').disabled = loading;
}

function goToWeek(key) {
  const bounds = dateBounds();
  viewWeek = startOfWeek(key);
  const available = weekDates(viewWeek).find(date => grouped.has(date));
  day = available || (viewWeek < bounds.min ? bounds.min : viewWeek);
  viewMonth = day.slice(0, 7);
  renderCalendar();
  renderTimes();
  syncUrl();
  $('week-scroll').scrollTop = 0;
  $('week-scroll').scrollLeft = 0;
}

for (const name of ['month', 'week']) $('view-' + name).onclick = () => {
  if (!cfg) return;
  layout = name + '_view';
  viewWeek = startOfWeek(day || dateBounds().min);
  renderLayout();
  renderCalendar();
  renderTimes();
  syncUrl();
};
$('prev-week').onclick = () => goToWeek(shiftDate(viewWeek, -7));
$('next-week').onclick = () => goToWeek(shiftDate(viewWeek, 7));
$('today-week').onclick = () => goToWeek(dateBounds().min);
$('week-refresh').onclick = () => loadSlots();

function pick(slot) {
  chosen = slot;
  $('chosen-date').textContent = dateLabel(dateKey(slot.start, viewerTz), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  $('chosen-time').textContent = formatTime(slot.start) + ' – ' + formatTime(slot.end);
  $('form-msg').textContent = '';
  show('form');
  $('guest-name').focus({ preventScroll: true });
  if (matchMedia('(max-width: 760px)').matches) $('form-title').scrollIntoView({ block: 'start' });
}

$('prev-month').onclick = () => { viewMonth = shiftMonth(viewMonth, -1); renderCalendar(); renderTimes(); };
$('next-month').onclick = () => { viewMonth = shiftMonth(viewMonth, 1); renderCalendar(); renderTimes(); };
for (const value of [12, 24]) for (const prefix of ['', 'week-']) $(prefix + 'format-' + value).onclick = () => { hour12 = value === 12; renderTimes(); syncUrl(); };
$('refresh-times').onclick = () => loadSlots();
$('back').onclick = () => {
  show('pick');
  $('tz').disabled = false;
  loadSlots();
  $(layout === 'week_view' ? 'week-label' : 'month-label').scrollIntoView({ block: 'nearest' });
};

$('form').onsubmit = async (event) => {
  event.preventDefault();
  if (!chosen || $('submit').disabled) return;
  const form = new FormData($('form'));
  $('submit').disabled = true;
  $('back').disabled = true;
  $('submit').textContent = cfg.requireApproval ? 'Sending request…' : 'Booking…';
  $('form-msg').textContent = '';
  try {
    const result = await api('/api/book', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ start: chosen.start, duration, tz: viewerTz, code, name: form.get('name'), email: form.get('email'), topic: form.get('topic'), note: form.get('note'), website: form.get('website') }),
    });
    $('done-title').textContent = cfg.requireApproval ? 'Request sent' : "You're booked";
    $('done-text').textContent = (cfg.requireApproval ? 'Your time is held while ' + cfg.hostName + ' confirms your request.' : 'Your time with ' + cfg.hostName + ' is confirmed.') + ' The calendar invite and meeting link will be sent to ' + form.get('email') + (cfg.invitesFrom ? ' from ' + cfg.invitesFrom : '') + '.';
    $('done-summary').replaceChildren(
      el('strong', {}, cfg.title),
      el('span', {}, dateLabel(dateKey(chosen.start, viewerTz), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })),
      el('span', {}, formatTime(chosen.start) + ' – ' + formatTime(chosen.end) + ' · ' + duration + ' minutes'),
      el('span', { class: 'muted' }, viewerTz.replace(/_/g, ' ')),
    );
    $('status-link').href = result.statusPath;
    show('done');
    $('done-title').setAttribute('tabindex', '-1');
    $('done-title').focus();
  } catch (error) {
    $('form-msg').textContent = error.status === 409 ? 'That time was just taken. Go back to choose another available time.' : error.message;
  } finally {
    $('submit').disabled = false;
    $('back').disabled = false;
    $('submit').textContent = submitLabel();
  }
};

$('code-form').onsubmit = (event) => {
  event.preventDefault();
  code = $('code').value.trim();
  if (!code) return;
  $('code-go').disabled = true;
  $('code-msg').textContent = '';
  const url = new URL(location.href);
  url.searchParams.set('code', code);
  history.replaceState(null, '', url);
  loadSlots();
};

(async () => {
  try {
    cfg = await api('/api/config');
    document.title = cfg.title;
    $('title').textContent = cfg.title;
    $('host-name').textContent = cfg.hostName;
    showBrand(cfg);
    $('submit').textContent = submitLabel();
    if (cfg.requireApproval) {
      $('sub').textContent = 'Pick a time. ' + cfg.hostName + ' confirms each request and sends the invite.';
      $('form-intro').textContent = 'Your time will be held while ' + cfg.hostName + ' confirms your request.';
    } else {
      $('sub').textContent = "Pick a time and it's booked. " + cfg.hostName + ' sends the invite.';
      $('form-intro').textContent = 'Your time is confirmed as soon as you book it.';
      $('link-note').textContent = 'Meeting link in the invite';
      $('form-note').textContent = "You'll receive a calendar invite after you book.";
      $('status-link').textContent = 'View your booking';
      $('done-note').textContent = 'Keep your private status link to see updates or cancel your booking.';
    }
    duration = cfg.durations.includes(Number(params.get('duration'))) ? Number(params.get('duration')) : cfg.durations[0];
    const bounds = dateBounds();
    if (day && (day < bounds.min || day > bounds.max)) day = bounds.min;
    if (layout === 'week_view' && !day) day = bounds.min;
    renderLayout();
    fillTz();
    renderDurations();
    renderCalendar();
    renderTimes();
    if (cfg.codeRequired && !code) { show('code'); return; }
    show('pick');
    await loadSlots();
  } catch {
    $('empty-title').textContent = 'Unable to load this page';
    $('pick-msg').textContent = 'Please check your connection and try again.';
    $('refresh-times').hidden = false;
  }
})();
setInterval(() => { if (cfg && step === 'pick' && !document.hidden && !loading) loadSlots(); }, 60000);
