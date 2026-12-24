# Book

**Self-hosted booking for people and agents, by Quirq.**

Share a link, let visitors choose a time, and let your agent handle calendar checks
and invitations. Book provides a booking page, availability engine, request queue,
and private status links in one small Node.js application.

[Live demo](https://book.quirq.dev/) ·
[Week view](https://book.quirq.dev/?layout=week_view) ·
[Agent guide](docs/agents.md) · [Deployment guide](docs/deployment.md)

![Book's weekly calendar](docs/images/booking-week.png)

## Features

- Month and week calendars, week navigation, and a Today button.
- Visitor time zones, 12/24-hour clocks, and configurable meeting durations.
- Responsive forms and calendars, including a scrolling week on mobile.
- Shareable links preserving the date, layout, duration, and time zone.
- Booking holds, buffers, minimum notice, and configurable working hours.
- A bearer-authenticated HTTP API and CLI for agents or ordinary scripts.
- Approve each meeting, or let a picked time confirm at once.
- Your own name and logo.
- Private status links, confirmation updates, and cancellation of pending requests.
- Optional calendar sync: Book reads your calendar's private iCal address itself every few minutes.
- Automatic booking pauses when no source of busy times is current.
- Atomic JSON persistence, Docker deployment, and no runtime dependencies or build step.

## Calendar sync

Book can read your busy times itself, with no API keys and no agent publishing:

1. In Google Calendar on the web, open Settings, click your calendar under
   "Settings for my calendars", then Integrate calendar, and copy
   **Secret address in iCal format**.
2. Run `node tools/calendar.mjs` and paste it. The tool reads the calendar from your
   computer, shows the next week's busy times, and saves the address to
   `config/calendar-url` (ignored by Git).
3. Rebuild and deploy. `/healthz` reports `calendarSync.ok` and the last read time.

Book reads the address every 5 minutes. Events marked free, cancelled, or declined
by you are ignored; recurring events, moved or cancelled occurrences, and all-day
events are expanded in their own time zones. If reads fail for `staleMinutes`, booking
pauses instead of offering times from an old copy. Times held by requests always block.

The secret address gives read access to your calendar's details. Keep it out of chat
and source control; `node tools/calendar.mjs --check` re-tests the saved one, and
Google's "Reset" button on the same page revokes it. Agents can still publish `open`
windows and `hours` (for travel) alongside the synced calendar.

## How it works

1. Book reads your calendar's busy times from its private iCal address (see
   [Calendar sync](#calendar-sync)), and/or an agent publishes busy intervals.
2. Book calculates available slots using those intervals and your scheduling rules.
3. A visitor requests a slot. Book holds it and creates a pending request, or confirms it
   at once if you turned approval off.
4. Your agent checks the calendar again, creates the event and invitation, then
   confirms the request through Book's API. Otherwise, it declines the request.
5. The visitor's private status page displays the result.

Book's scheduling engine runs locally without an external scheduling service.
Calendar access, Google Meet creation, email delivery, and periodic agent runs
are supplied by your own integration. They are not built into this repository.
Any agent or script that makes HTTP requests can use Book; Claude is one option.

## Quick start

Use Node.js 22 or newer. The declared minimum is Node.js 20.12.
No `npm install` is necessary: there are no package dependencies.

```sh
git clone https://github.com/quirq-ai/book.git
cd book
```

**With a coding agent:** open the folder in Claude Code and type `/setup`, or tell any other agent
"set up Book for me". It asks for your name, logo (optional), calendar, whether you approve each
meeting, and your hours, then checks everything before deploying. The steps are in [AGENTS.md](AGENTS.md).

**By hand:** pass the same answers yourself.

```sh
node tools/setup.mjs --name "Ada Lovelace" --timezone Europe/London --logo none --calendar ical --approval yes
node tools/calendar.mjs        # only for --calendar ical: paste your calendar's private address
node tools/setup.mjs --check   # says READY to deploy, or what is still missing
node src/server.js
```

Open [localhost:3000](http://localhost:3000). With `--calendar agent`, the page displays
**Availability updating** until your agent publishes availability. With `--calendar none`, your weekly
hours are always offered, and Book can't see meetings you made elsewhere. More options, such as hours and
an access code, are listed at the top of [tools/setup.mjs](tools/setup.mjs).

Setup creates a private token in `config/agent-token` and writes only its SHA-256
hash into `config/booking.json`. Both files are ignored by Git; the raw token is
also excluded from Docker images. Re-running setup preserves the token and settings.

### Connect an agent

In another terminal:

```sh
export BOOKING_URL=http://localhost:3000
export BOOKING_TOKEN_FILE="$PWD/config/agent-token"
node tools/agent.mjs state
node tools/agent.mjs pending
```

PowerShell:

```powershell
$env:BOOKING_URL='http://localhost:3000'
$env:BOOKING_TOKEN_FILE=(Join-Path (Get-Location) 'config/agent-token')
node tools/agent.mjs state
node tools/agent.mjs pending
```

Publish actual calendar intervals with `node tools/agent.mjs publish < availability.json`.
In PowerShell, use `Get-Content -Raw availability.json | node tools/agent.mjs publish`.
See [the agent guide](docs/agents.md) for payloads and the invitation workflow.

## Configuration

Settings come from `config/booking.json`, overridden by environment variables.
`CONFIG_FILE` selects another file. See [the example](config/booking.example.json).

| Setting | Environment variable | Purpose |
| --- | --- | --- |
| `title`, `hostName` | `TITLE`, `HOST_NAME` | Public title and host name |
| `timezone` | `TIMEZONE` | Host's IANA time zone, such as `Asia/Colombo` |
| `hours` | `HOURS` | Hours, e.g. `mon-fri 10:00-13:00,15:00-19:00` |
| `durations` | `DURATIONS` | Allowed minutes; array or comma-separated environment value |
| `stepMin`, `bufferMin` | `STEP_MIN`, `BUFFER_MIN` | Slot spacing and meeting buffers |
| `minNoticeHours`, `daysAhead` | `MIN_NOTICE_HOURS`, `DAYS_AHEAD` | Notice and horizon |
| `staleMinutes` | `STALE_MINUTES` | Pause after this long without a calendar read or publish |
| `calendarUrlFile`, `calendarUrl` | `CALENDAR_URL_FILE`, `CALENDAR_URL` | Private iCal address(es); file defaults to `config/calendar-url` |
| `calendarSyncMinutes` | `CALENDAR_SYNC_MINUTES` | How often the calendar is read (default 5) |
| `calendarEmail` | `CALENDAR_EMAIL` | Your address(es) on invitations, if declines aren't recognised |
| `invitesFrom` | `INVITES_FROM` | Displayed sender; does not configure email |
| `accessCode` | `ACCESS_CODE` | Optional booking-page code |
| `requireApproval` | `REQUIRE_APPROVAL` | `true` (default): you confirm each request. `false`: a picked time is confirmed at once |
| `calendar` | `CALENDAR` | `ical`, `agent`, or `none` to offer the weekly hours without a calendar |
| `logo` | `LOGO` | Path to an SVG, PNG, JPG or WebP; `none` shows the host's name |
| `agentTokenHash` | `AGENT_TOKEN_HASH` | SHA-256 of the agent token |
| `agentTokenFile`, `agentToken` | `AGENT_TOKEN_FILE`, `AGENT_TOKEN` | Runtime token alternatives |
| `maxPendingPerEmail` | `MAX_PENDING_PER_EMAIL` | Pending request limit per address |
| `port`, `dataDir` | `PORT`, `DATA_DIR` | HTTP port and data directory |
| `trustProxy` | `TRUST_PROXY` | Trust forwarded IPs for rate limits; only behind a trusted proxy |

The example offers 30/60-minute meetings, a 30-minute grid, 15-minute buffers,
12-hour notice, a 21-day horizon, and a 150-minute availability timeout. Its hours
are weekdays 10:00-13:00 and 15:00-18:00 in New York. An agent can change the hours,
or offer one-off windows, through the agent API without a redeploy.

Links support `layout=month_view` or `layout=week_view`, `date=YYYY-MM-DD`,
`duration=30`, `tz=Asia/Colombo`, and `timeFormat=12` or `24`. If an access code
is configured, share it separately or include `code=...` in the link.

## Docker

Finish setup before building:

```sh
node tools/setup.mjs --check
docker build -t quirq-book .
docker run -d --name quirq-book --restart unless-stopped -p 127.0.0.1:3000:3000 -v quirq-book-data:/app/data -e TRUST_PROXY=false quirq-book
```

The image includes settings and the token hash; the raw token is excluded.
Use HTTPS through a reverse proxy for public deployments. Mount persistent storage
at `/app/data` and run **one replica**: the store and booking lock are process-local.
See [deployment](docs/deployment.md) for Liftoff, health checks, and backups.

## Development

```sh
npm test
```

The tests cover booking conflicts and holds, authentication, validation,
the agent client, scheduling rules, date boundaries, time zones, and DST.
The UI has also been checked at desktop, tablet, and phone sizes.
GitHub Actions runs the automated suite on pushes and pull requests.

| Path | Contents |
| --- | --- |
| `public/` | Booking UI, status page, calendar helpers, local assets |
| `src/server.js` | HTTP routes, authentication, static files, rate limits |
| `src/booking.js` | Holds, requests, agent actions, freshness checks |
| `src/slots.js`, `src/tz.js` | Slot calculation and time-zone conversion |
| `src/store.js` | Atomic JSON persistence |
| `src/config.js`, `config/booking.example.json` | Settings and example |
| `AGENTS.md`, `.claude/skills/setup/` | Setup questions for coding agents |
| `tools/` | Setup, calendar and agent CLIs |
| `test/` | Node's built-in test suite |

Contributions are welcome through issues and pull requests. Describe your change
and run `npm test` before submitting.

## Security and operational limits

- Agent routes require a bearer token and return 404 without valid authentication.
- Private status links keep the guest token in the URL fragment.
- Input validation, rate limits, a form honeypot, and same-origin POST checks are included.
- Browser security headers are set; fonts and assets are served locally.
- Pending and confirmed requests block overlapping slots within a single instance.
  The agent must still recheck the external calendar before sending an invitation.
- JSON files are not encrypted. Protect and back up the data volume.
- Credentials, local configuration, booking records, logs, and temporary test files
  are excluded from the repository.

## License

[MIT](LICENSE). Inter uses the [SIL Open Font License](public/fonts/LICENSE.txt).
See [third-party notices](THIRD_PARTY_NOTICES.md) for font and branding information.

