# Agent integration

Book exposes a plain HTTP API for agents, scheduled scripts, and calendar adapters.
Calendar credentials and invitation delivery stay in your external integration.

## Authentication

Run `node tools/setup.mjs`, then give your agent the Book URL and the token from
`config/agent-token` through its secret store. Keep the token out of booking links,
repositories, and browser-side code.

Agent requests need `Authorization: Bearer <token>`. The CLI reads
`BOOKING_TOKEN_FILE` or `BOOKING_TOKEN`; its fallback is `~/.quirq-booking/token`.
The server can verify a SHA-256 hash so the usable token need not be in the image.

## API

| Method and path | Purpose |
| --- | --- |
| `GET /api/agent/state` | Feed freshness, request counts, and storage information |
| `GET /api/agent/availability` | Last published busy/open intervals |
| `PUT /api/agent/availability` | Replace the availability snapshot |
| `GET /api/agent/requests?status=pending` | List pending requests |
| `GET /api/agent/requests?status=confirmed&since=<ISO>` | Filter by status and last update |
| `POST /api/agent/requests/<id>` | Confirm, decline, or cancel a request |

### Publish availability

Send a complete busy snapshot covering the booking horizon, with buffers at its
boundaries. Use ISO timestamps with UTC or an explicit offset. These dates are
illustrative; generate current intervals from the real calendar.

```json
{
  "busy": [
    { "start": "2026-12-10T09:00:00Z", "end": "2026-12-10T10:00:00Z" }
  ],
  "source": "calendar-sync"
}
```

`busy` is required. An empty list means there are no busy intervals: only publish
that when accurate. If calendar access fails, let the freshness timeout pause booking.

`busy` replaces the previous list on every publish. The other fields are kept
until you change them, so a routine that only syncs the calendar can send `busy`
alone without undoing anything set by hand:

- `open`: intervals that replace the weekly hours, for example while the host is
  travelling. Leave it out to keep the last windows; windows that have ended drop
  off by themselves. `open: []` offers no windows, `open: null` returns to the
  weekly hours.
- `hours` and `timezone`: change the weekly hours without a redeploy, such as
  `"hours": "mon-fri 10:00-13:00,15:00-18:00", "timezone": "America/New_York"`.
  `timezone` alone moves the current hours to another zone. `hours: null` returns
  to the configured hours.

The response includes `version`, `updatedAt`, `busyCount`, `openWindows`, `hours`,
`timezone`, `hoursFrom` (`config` or `agent`), and `pendingClashes`. Review pending
clashes before confirming invitations.

```sh
node tools/agent.mjs publish < availability.json
node tools/agent.mjs availability
node tools/agent.mjs pending
```

### Confirm or decline

After checking the latest calendar and creating the event and invitation:

```json
{
  "action": "confirm",
  "inviteId": "calendar-event-id",
  "message": "Your calendar invitation includes the meeting link."
}
```

Alternatively, send `{"action":"decline","message":"This time is no longer available."}`.
Use `cancel` for a host cancellation of a pending or confirmed request. Cancelling
inside Book does not delete the external calendar event; your integration handles that.

```sh
node tools/agent.mjs confirm REQUEST_ID --invite-id EVENT_ID --message "Invitation sent."
node tools/agent.mjs decline REQUEST_ID --message "This time is no longer available."
node tools/agent.mjs cancel REQUEST_ID --message "Cancelled by the host."
```

Repeating the same decision returns the current request. This does not make
external invitation creation idempotent: use the Book request ID to deduplicate
calendar events, especially after an API call fails following invitation creation.

### Instant bookings

With `requireApproval: false`, a booking is `confirmed` as soon as the guest makes it, with `autoConfirmed: true` and
no `inviteId`. It still needs a calendar event and invitation: `node tools/agent.mjs to-invite` lists these, and
`/healthz` counts them as `awaitingInvite`. After sending the invitation, record it with
`node tools/agent.mjs confirm REQUEST_ID --invite-id EVENT_ID`. Guests can cancel an instant booking until then.

Confirmation may include `start` and `end` for a different agreed time. The agent
is responsible for checking that replacement time against the calendar.

## Suggested monitoring cycle

With [calendar sync](../README.md#calendar-sync) on, Book keeps busy times current by
itself: skip step 4, and watch `GET /healthz` (`calendarSync.ok`, `pendingRequests`,
no token needed) to know when requests are waiting. Publish only to set `open`
windows or `hours`, with `"busy": []`.

Without calendar sync, run one worker periodically, at least as often as the freshness
limit (default 150 minutes, so an hourly routine leaves room for one missed run):

1. Fetch pending requests, and instant bookings that still need an invite (`to-invite`).
2. Check the actual calendar and existing invitation state for each request.
3. Create the event and meeting link, send the invitation, then confirm in Book.
   Decline with a useful message if the request cannot be fulfilled.
4. Read the calendar through `daysAhead` plus an extra day and publish its busy times.
   Send `busy` only, so any `open` or `hours` set by hand stay in force.
   Exclude events marked free or declined by the host.
5. Handle `pendingClashes` and report failures in your monitoring system.

Book does not install this worker or provision a Google connector. Your agent needs
authorized calendar access and a network route to the public Book URL.

## Agents as booking guests

1. `GET /api/config` to discover durations and access-code requirements.
2. `GET /api/slots?duration=30` (plus `code` if required).
3. `POST /api/book` with `start`, `duration`, `name`, `email`, `topic`, `tz`,
   optional `note`, and optional `code`.
4. Keep the returned `statusPath` private. Its fragment is the guest token.
5. `GET /api/requests/<id>` with `x-request-token` set to that fragment to check status.

A booking response is `pending`, or `confirmed` when the host has turned approval off. Neither means the calendar
invitation has been sent. Guests can
cancel a pending request with `POST /api/requests/<id>/cancel` and `{"token":"<guest-token>"}`.
