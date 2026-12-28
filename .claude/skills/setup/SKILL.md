---
name: setup
description: Set up, customize or deploy this booking page. Asks for the host's name, logo (optional), calendar, whether meetings need approval, and hours, then saves and checks the settings. Use before any first deployment.
---

Follow "Setting up Book for someone" in `AGENTS.md` at the root of this repository, from the first question to the
deployment check. Ask the questions with AskUserQuestion where the answer is a choice (calendar, approval, where it
will run) and in plain text where it isn't (name, logo file). Don't deploy until `node tools/setup.mjs --check` says
`READY to deploy.` and the user has said yes to the settings you read back.

$ARGUMENTS
