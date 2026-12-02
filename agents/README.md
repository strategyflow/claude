# Always-on agents

Six agents that run on your Mac all the time, built on [`@aoa-dev/sdk`](https://github.com/bubbleptr/aoa). Three react as things happen; three run at set times.

| Agent | When | What it does | What it can't do |
|---|---|---|---|
| `triage` | **Always on**: within ~2 min of new email in your Primary inbox | Reads it, drafts replies to anything that needs you, messages you only if something does | Send, delete, archive or label mail |
| `coding` | **Always on**: within ~1 min of an issue getting the `claude` label | Makes the change on a branch and opens a pull request | Push to `main`, merge, force-push |
| `prep` | **Always on**: ~30 min before each meeting with other people | Who's coming, your last emails with them, what to raise | Change anything |
| `brief` | 07:19 weekdays | Today's calendar, what needs a reply, anything held overnight | Change anything |
| `followup` | 10:15 weekdays | Drafts nudges for emails you sent that never got a reply | Send anything |
| `weekly` | Fridays 17:17 | What got done, what still waits on you, next week | Change anything |

Quiet hours are 22:00–07:00: agents hold anything that can wait and the morning brief passes it on.
Promotions, social and update emails are skipped before any AI sees them, so newsletters cost nothing.

**Dashboard:** http://127.0.0.1:4777 while it runs. It shows every agent, approval requests with Approve/Deny buttons, a Run now button for each agent, a box to give any agent an instruction, and all messages. It's only reachable from your own Mac.

Messages also pop up as notifications and are saved to `.aoa/messages.md`.

> These replace the scheduled tasks in your Claude account. Once this is running, pause those in the control panel, or you'll get everything twice.

## Set up (about 20 minutes)

1. Install Bun: `curl -fsSL https://bun.sh/install | bash`
2. Get the code: `git clone https://github.com/strategyflow/claude.git && cd claude/agents`, then `bun install` and `cp .env.example .env`
3. Put your Anthropic API key in `.env` (`ANTHROPIC_API_KEY`).
4. Google, for everything except `coding`:
   1. In [Google Cloud Console](https://console.cloud.google.com), create a project and enable the **Gmail API** and **Google Calendar API**.
   2. Under "OAuth consent screen", add yourself as a test user. Under "Credentials", create an OAuth client of type **Desktop app**; put its ID and secret in `.env`.
   3. Run `bun run google-auth`, open the link, sign in, and paste the printed `GOOGLE_REFRESH_TOKEN` line into `.env`.
5. Slack (optional): a user token (`xoxp-…`) with `search:read`, `im:history`, `im:read`, `users:read` in `SLACK_USER_TOKEN`.
6. Coding: install the GitHub CLI (`brew install gh`), run `gh auth login`, and set `REPO_DIR` in `.env` to the full path of the `claude` folder you cloned.
7. Try it in the foreground: `bun start`, then open http://127.0.0.1:4777. Ctrl-C to stop.
8. Keep it running for good: `./scripts/install-mac.sh`. It starts at login, restarts if it stops, and keeps the Mac awake while plugged in. Undo with `./scripts/install-mac.sh uninstall`.

Any agent whose keys are missing is skipped; the others still run.

**Your Mac has to be on.** A closed laptop lid still sleeps unless an external display and power are connected. While it's asleep nothing runs; when it wakes, the agents catch up on what arrived meanwhile.

## From the terminal

```bash
bun run messages              # the last 10 messages
bun run status                # is it running, does anything wait for you
bun run run-now triage        # run an agent now
bun run send coding "In the PR for issue 7, also update the README"
bun run answer <id> approve   # or: deny "reason"
```

## How it decides what needs you

Reading, drafting and common git/gh/test commands run on their own. Anything else the coding agent wants to run (installing a package, deleting files, any command with `;`, `|` or `$(...)`) stops and asks you, on the dashboard and as a notification. Pushing to `main`, merging, force-pushing and `gh api` are always refused.

## Change things

- **Times** of the timed agents: `JOBS` in `src/wiring.ts`. **How often** the always-on ones check: `WATCH`.
- **What an agent does**: its instructions in `src/prompts.ts`.
- Restart afterwards: `./scripts/install-mac.sh` again (or Ctrl-C and `bun start`).

## Develop

`bun test` runs the tests with a fake model: no API calls, no real email.
