# Deployment

Book runs as one Node.js process, directly or inside Docker. The image listens
on port 3000 and stores requests and availability under `/app/data`.

## Prepare

1. Clone this repository and run setup with your answers (see the [quick start](../README.md#quick-start)).
2. Run `node tools/setup.mjs --check` until it says `READY to deploy.`
3. Keep `config/agent-token` in your agent's secret store. Git and Docker exclude it.
4. Run `npm test`, then build the Docker image.
5. Mount durable storage at `/app/data`, expose through HTTPS, and run exactly one
   instance. Multiple workers or replicas do not share the booking lock.

`config/booking.json` is ignored by Git but included in locally built images.
Setup places a token hash in that file. If building from a clean Git checkout
without running setup, configure runtime environment variables or mount a settings
file using `CONFIG_FILE`.

Keep plain tokens out of the build context. `config/calendar-url` (from
`node tools/calendar.mjs`) is copied into the image so the app can read your calendar;
push it only to a private registry, or pass `CALENDAR_URL` at runtime instead. Runtime
alternatives are `AGENT_TOKEN_HASH`, `AGENT_TOKEN_FILE`, and `AGENT_TOKEN`.

## Liftoff / XO Launchpad

1. Create an app with port **3000** and persistent storage at **`/app/data`**. The disk can only be added
   when the app is created; without one, every deploy erases the bookings.
2. Add it in Liftoff with the platform's registry configuration and push credentials.
3. Set this checkout as the source and `Dockerfile` as the Dockerfile.
4. Deploy through Liftoff, then wait for the container to become healthy.
5. Check `/healthz` and authenticated `/api/agent/state` before sharing the link.

Launchpad's GitHub template builds from your repository instead, so your fork must contain the settings:
`git add -f config/booking.json` (and `config/logo.*`, if you have one). Never add `config/agent-token` or
`config/calendar-url`. If you use an access code, leave it out of a public fork. Set `ACCESS_CODE` and
`CALENDAR_URL` in the app's Environment tab, marked as sensitive.

Use your own slot for a new Liftoff deployment. The CLI accepts
`node /path/to/liftoff/bin/liftoff.js deploy <slot>`.

The agent must reach the public hostname. If its environment restricts domains,
configure an allowed custom domain and use it for `BOOKING_URL`.

## Health and persistence

`GET /healthz` reports `ok`, `agentApi`, `availabilityFresh`, `calendarSync`
(`configured`, `ok`, `lastSyncAt`, `lastError`) and `pendingRequests` (a count only).
The calendar address itself is never logged or returned.

- `agentApi: true` means authentication is configured, not that an agent is running.
- `availabilityFresh: false` means booking is paused until the next valid publish.
- Authenticated state includes `storage.separateDataFilesystem` on Linux. Check it
  alongside your platform's volume configuration; it is not a backup guarantee.

The container briefly starts as root to set data-directory ownership, then drops
to the `node` user. Use a trusted reverse proxy for public traffic. Set
`TRUST_PROXY=false` for direct connections: by default, the first forwarded IP is
used for rate limiting.

## Backups and token rotation

Back up `/app/data/requests.json`, `/app/data/availability.json`, and private
configuration. Stop the process or use a consistent volume snapshot while copying.
Restore with the same settings and only one process against the restored directory.
These files contain personal information and private status tokens.

To rotate an agent token, securely replace `config/agent-token` with a random value
of at least 24 characters, rerun setup, and rebuild/redeploy. Update the agent's
secret to match. Setup otherwise preserves the existing token.

Deploying Book does not install an agent monitor, Google OAuth, Google Meet, email,
or SMTP. Configure your integration using the [agent guide](agents.md). The local
scheduling engine works without those external services; calendar sync and
invitations need a provider integration or another process you control.
