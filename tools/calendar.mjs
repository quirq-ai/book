// Connect your Google Calendar: paste its secret iCal address once. This checks it from your computer,
// shows what it read, and saves it to config/calendar-url (ignored by Git, included in your built image).
//
//   node tools/calendar.mjs           paste a new address
//   node tools/calendar.mjs --check   re-check the saved one
//
// Where to find the address: Google Calendar on the web > Settings (gear) > under "Settings for my calendars"
// click your calendar > Integrate calendar > "Secret address in iCal format" > copy.
// If your Workspace hides the secret address: under "Access permissions for events" tick "Make available to public"
// with "See only free/busy (hide details)", then copy "Public address in iCal format" instead (busy blocks only, no titles).
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { fetchFeed, feedUrls, checkFeedUrls } from '../src/calendar-sync.js';
import { busyFromIcs, parseIcs, ownerEmails } from '../src/ics.js';

const file = new URL('../config/calendar-url', import.meta.url);
const configFile = new URL('../config/booking.json', import.meta.url);
const example = new URL('../config/booking.example.json', import.meta.url);
const config = JSON.parse(fs.readFileSync(fs.existsSync(configFile) ? configFile : example, 'utf8'));
const tz = config.timezone || 'America/New_York';

let urls;
if (process.argv.includes('--check')) {
  if (!fs.existsSync(file)) { console.error('No saved address yet. Run: node tools/calendar.mjs'); process.exit(1); }
  urls = feedUrls(fs.readFileSync(file, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'));
} else {
  console.log('Paste your calendar\'s "Secret address in iCal format" and press Enter.');
  console.log('(Google Calendar > Settings > your calendar > Integrate calendar.) It is not shown to anyone else.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  urls = feedUrls(await rl.question('> '));
  rl.close();
}

const problems = urls.length ? checkFeedUrls(urls) : ['nothing was pasted'];
if (problems.length) { console.error(`Not saved: ${problems.join('; ')}.`); process.exit(1); }

const now = new Date();
let total = 0;
for (const [i, url] of urls.entries()) {
  let text;
  try { text = await fetchFeed(url); } catch (e) { console.error(`Not saved: ${e.message}.`); process.exit(1); }
  const cal = parseIcs(text, tz);
  const r = busyFromIcs(text, { from: now, to: new Date(now.getTime() + 7 * 86400000), fallbackTz: tz, owner: config.calendarEmail });
  total += r.busy.length;
  const who = [...ownerEmails(cal, config.calendarEmail)].join(', ') || 'unknown';
  console.log(`Calendar ${i + 1}: read ${cal.events.length} events (owner: ${who}).`);
  if (/\/public\/basic\.ics/.test(url)) console.log('This is the public address: it works if the calendar is shared publicly as "See only free/busy".');
  if (!cal.events.length) console.log('No events came back. If this is the public address, check "Make available to public" is on in the same settings page.');
  console.log(`Busy in the next 7 days (${tz}): ${r.busy.length} time(s).`);
  for (const [s, e] of r.busy.slice(0, 5)) {
    const f = (t, o) => new Date(t).toLocaleString('en-US', { timeZone: tz, ...o });
    console.log(`  ${f(s, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} to ${f(e, { hour: 'numeric', minute: '2-digit' })}`);
  }
}

if (!process.argv.includes('--check')) {
  fs.writeFileSync(file, '# Secret iCal address(es), one per line. Keep private: anyone with it can read the calendar.\n' + urls.join('\n') + '\n', { mode: 0o600 });
  console.log('Saved to config/calendar-url. Now redeploy with Liftoff; the page reads your calendar every 5 minutes.');
} else console.log('The saved address works.');
