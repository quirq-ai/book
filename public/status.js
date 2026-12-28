import { dateKey, dateLabel, timeLabel } from './calendar.js';
import { showBrand } from './brand.js';
const $ = (id) => document.getElementById(id);
const id = location.pathname.split('/').pop();
const token = location.hash.slice(1);
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
let pending = false;

const EXPLAIN = {
  pending: 'Your request is waiting for confirmation. The time is held for you meanwhile.',
  confirmed: 'Your meeting is confirmed. The calendar invite with the meeting link has been sent to your email.',
  declined: "This time didn't work out. Please pick another time.",
  cancelled: 'This request has been cancelled.',
  expired: 'This request was not answered before its time passed.',
};

async function load() {
  try {
    const res = await fetch('/api/requests/' + id, { headers: { 'x-request-token': token } });
    if (!res.ok) {
      if (res.status === 404) {
        pending = false;
        $('when').textContent = 'Request not found';
        $('msg').textContent = 'Check that you opened the whole private link, including the part after #.';
        $('status').hidden = true;
        $('cancel').hidden = true;
        return;
      }
      throw new Error('Unable to refresh your request. Please try again shortly.');
    }
    const request = await res.json();
    pending = request.status === 'pending' || request.awaitingInvite;
    $('msg').textContent = '';
    $('when').textContent = dateLabel(dateKey(request.start, tz), { weekday: 'long', month: 'long', day: 'numeric' });
    $('what').textContent = timeLabel(request.start, tz, true) + ' – ' + timeLabel(request.end, tz, true) + ' · ' + request.durationMin + ' minutes · ' + tz.replace(/_/g, ' ');
    $('status').textContent = request.statusText;
    $('status').className = 'status ' + request.status;
    $('status').hidden = false;
    $('explain').textContent = (request.awaitingInvite ? 'Your meeting is confirmed. The calendar invite with the meeting link will be sent to your email.' : EXPLAIN[request.status]) + (request.status === 'confirmed' && request.invitesFrom ? ' It comes from ' + request.invitesFrom + '.' : '') + (request.message ? ' ' + request.message : '');
    $('cancel').hidden = !request.canCancel;
  } catch (error) {
    $('msg').textContent = error.message;
  }
}

$('cancel').onclick = async () => {
  $('cancel').disabled = true;
  try {
    const res = await fetch('/api/requests/' + id + '/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error || 'Could not cancel your request. Please try again.');
    await load();
  } catch (error) {
    $('msg').textContent = error.message;
  } finally { $('cancel').disabled = false; }
};
fetch('/api/config').then((res) => res.json()).then(showBrand).catch(() => {});
load();
setInterval(() => { if (pending && !document.hidden) load(); }, 20000);
