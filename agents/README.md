# Always-on agents

Three agents that run all day on your own computer or server, built on [`@aoa-dev/sdk`](https://github.com/bubbleptr/aoa):

| Agent | When (UK time) | What it does | What it can't do |
|---|---|---|---|
| `brief` | 07:19 weekdays | Today's calendar, emails and Slack waiting on you | Change anything |
| `triage` | 08:48, 12:48, 17:48 weekdays | Sorts new email, saves draft replies | Send, delete, archive or label mail |
| `coding` | 09:47, 12:47, 18:47 daily | Turns issues labelled `claude` into pull requests | Push to `main`, merge, force-push |

Messages go to `.aoa/messages.md` and pop up as desktop notifications (macOS, or Linux with `notify-send`).
State lives in one SQLite file, so you can stop and restart at any time and they carry on where they left off.

> These do the same jobs as the scheduled tasks in your Claude account. Pause those in the control panel once this is running, or you'll get everything twice.

## Set up (about 20 minutes)

1. Install Bun: `curl -fsSL https://bun.sh/install | bash`
2. In this folder: `bun install`, then `cp .env.example .env`
3. Put your Anthropic API key in `.env` (`ANTHROPIC_API_KEY`).
4. Google, for `brief` and `triage`:
   1. In Google Cloud Console, create a project, enable the **Gmail API** and **Google Calendar API**.
   2. Create an OAuth client of type **Desktop app**; put its ID and secret in `.env`.
   3. Run `bun run google-auth`, open the link, sign in, and paste the printed `GOOGLE_REFRESH_TOKEN` line into `.env`.
5. Slack (optional): put a user token (`xoxp-…`) with `search:read`, `im:history`, `im:read`, `users:read` in `SLACK_USER_TOKEN`.
6. Coding: clone this repo somewhere, sign in to the GitHub CLI (`gh auth login`), and set `REPO_DIR` to that clone's full path.
7. Start: `bun start`. Leave it running (see "Keep it running" below).

Any agent whose keys are missing is skipped; the others still run.

## Day to day

```bash
bun run messages              # the last 10 messages
bun run status                # is it running, does anything wait for you
bun run run-now triage        # run an agent now
bun run send coding "Look at issue 7 next"
bun run answer <id> approve   # or: deny "reason"
```

**Approvals.** Reading, drafting and common git/gh/test commands run without asking. Anything else the coding agent wants to run (installing a tool, deleting files, any command with `;`, `|` or `$(...)`) stops and asks you. Pushing to `main`, merging, force-pushing and `gh api` are always refused.

**Changing a schedule.** Edit `JOBS` in `src/wiring.ts` and restart.

**Changing what an agent does.** Edit its instructions in `src/prompts.ts` and restart.

## Keep it running

- **macOS:** run it in a terminal you leave open, or use a launchd agent.
- **Linux server:** a systemd service, for example:

```ini
[Service]
WorkingDirectory=/path/to/claude/agents
ExecStart=/home/you/.bun/bin/bun start
Restart=always
```

The machine has to be on and online at the scheduled times. If it goes down and comes back the same day, a run it missed meanwhile still happens.

## Develop

`bun test` runs the tests with a fake model: no API calls, no real email.
