# Book: instructions for coding agents

Book is a self-hosted booking page. One Node.js process, no dependencies, no build step.
`README.md` explains the product, `docs/agents.md` the HTTP API, `docs/deployment.md` hosting.

## Setting up Book for someone

Do this when the user asks to set up, customize, or deploy Book, and always before a first deployment.
In Claude Code it is also the `/setup` command.

**Ask first. Never deploy with example values, and never guess an answer.** Start with
`node tools/setup.mjs --check`: it lists what is already decided. Ask only for what is missing, using your
question tool if you have one, and offer the defaults below.

1. **Name.** "Whose booking page is this?" A person or a team; guests see it. Offer "Book time with <name>" as the title.
2. **Logo (optional).** "Do you have a logo file? You can skip this." SVG, PNG, JPG or WebP, under 1 MB. Skipped means
   the page shows the name instead. Don't use the Quirq logo for someone else's page.
3. **Calendar.** "Is there a calendar Book should check for busy times?"
   - *Google, Outlook, Apple or any calendar with an iCal address* → `ical`. Book reads it every 5 minutes.
   - *My agent will publish busy times* → `agent`. Booking stays paused until the first publish.
   - *No calendar* → `none`. The weekly hours are always offered, minus times booked in Book. Say plainly that Book
     then can't see the user's other meetings.
4. **Approval.** "Should you approve each meeting before it's confirmed?" The default is yes.
   - *Yes* → a request holds the time until the host, or their agent, confirms or declines it.
   - *No* → a picked time is confirmed at once.
   Also offer an access code, if only people who have the code should see times.
5. **Time zone, weekly hours and meeting lengths.** Suggest the computer's time zone, `mon-fri 10:00-13:00,15:00-18:00`
   and 30 and 60 minutes.
6. **Where it will run.** Locally, Docker on their own server, or XO Launchpad.

Save the answers in one command:

```sh
node tools/setup.mjs --name "Ada Lovelace" --logo ./logo.svg --calendar ical --approval yes \
  --timezone Europe/London --hours "mon-fri 09:00-12:00,13:00-17:00" --durations 30,60
```

`--logo none` skips the logo. `--access-code CODE` turns the code on. Run it again to change one setting: whatever you
leave out stays as it is.

For `ical`, ask the user to run `node tools/calendar.mjs` **in their own terminal** and paste the address there. The
address gives read access to their calendar, so never ask for it in chat, print it, or open `config/calendar-url`.

### Before you deploy

1. `node tools/setup.mjs --check` must end with `READY to deploy.` If it doesn't, ask for what it lists.
2. Run `npm test`, then `node src/server.js`, and let the user look at http://localhost:3000.
3. Read the settings back to the user in plain words, say where you will deploy, and wait for a yes.
4. Follow `docs/deployment.md`. Keep a persistent disk at `/app/data` and run exactly one instance.
5. Check `/healthz` on the public address. `availabilityFresh` must be `true`, or no times are shown.

### Tell the user this

Book does not send email or create calendar events. An agent or script does that through the API, for approved requests
and for instant bookings alike. Offer to set up that routine with them (`docs/agents.md`, "Suggested monitoring cycle").
Until it runs, they have to check for new bookings and send invites themselves:

```sh
node tools/agent.mjs pending     # waiting for approval
node tools/agent.mjs to-invite   # instant bookings that still need an invite
```

## Private files

Never commit, print or paste `config/agent-token` or `config/calendar-url`. Git ignores them, and `config/booking.json`.

## Changing the code

Run `npm test` before finishing. Don't add dependencies. Keep settings in `src/config.js`, documented in `README.md`.
