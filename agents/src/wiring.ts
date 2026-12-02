import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHost, dirMemory, sqliteStore, type Agent, type AgentSpec, type Channel, type Host, type ToolDef } from "@aoa-dev/sdk";
import { dirTranscripts, loopRuntime, type LoopComplete } from "@aoa-dev/sdk/loop";
import { fileChannel } from "./channel.ts";
import { codingTools, commandRules } from "./coding.ts";
import { calendarTools, gmailTools, googleClient } from "./google.ts";
import { claude } from "./model.ts";
import { BRIEF, CODING, FOLLOWUP, PREP, TRIAGE, WEEKLY } from "./prompts.ts";
import { slackTools } from "./slack.ts";
import { ukNowTool } from "./time.ts";
import { calendarWatch, ghCli, githubWatch, gmailWatch, type Poll } from "./watchers.ts";

/**
 * Agents that wake at a time of day (UK). Everything else is always on: triage on new email, coding on labelled
 * issues, prep before meetings. Edit and restart to change.
 */
export const JOBS = [
  { agent: "brief", id: "morning", h: 7, m: 19, days: "weekdays" },
  { agent: "followup", id: "daily", h: 10, m: 15, days: "weekdays" },
  { agent: "weekly", id: "friday", h: 17, m: 17, days: "friday" },
] as const;

/** How often each always-on agent looks for something new. */
export const WATCH = { triage: 120_000, coding: 60_000, prep: 300_000 } as const;

export type Env = Record<string, string | undefined>;
export type Wired = { host: Host; agents: Record<string, Agent>; dataDir: string; messagesFile: string; skipped: string[]; descriptions: Record<string, string> };
export type WireOptions = {
  complete?: LoopComplete;
  fetch?: typeof fetch;
  log?: (l: string) => void;
  gh?: (args: string[]) => Promise<string>;
  now?: () => number;
  /** Overrides triage's one-minute batching window (tests). */
  triageDebounceMs?: number;
};

/**
 * Builds the host and its agents from the environment. An agent whose credentials are missing is left out and named
 * in `skipped`, so the others still run. `complete`, `fetch`, `gh` and `now` can be swapped in tests.
 */
export function wire(env: Env, o: WireOptions = {}): Wired {
  const dataDir = resolve(env.DATA_DIR ?? ".aoa");
  mkdirSync(dataDir, { recursive: true });
  const messagesFile = join(dataDir, "messages.md");
  const host = createHost({ store: sqliteStore(join(dataDir, "agents.db")), ...(o.log ? { log: o.log } : {}) });
  const complete =
    o.complete ??
    (env.ANTHROPIC_API_KEY ? claude({ apiKey: env.ANTHROPIC_API_KEY, model: env.CLAUDE_MODEL || "claude-sonnet-5-5", ...(o.fetch ? { fetch: o.fetch } : {}) }) : null);
  const skipped: string[] = [];
  const agents: Record<string, Agent> = {};
  const descriptions: Record<string, string> = {};
  if (!complete) {
    skipped.push("all agents: ANTHROPIC_API_KEY is not set");
    return { host, agents, dataDir, messagesFile, skipped, descriptions };
  }
  const memory = dirMemory(join(dataDir, "memory")); // shared, so the brief can pass on what others held overnight

  const add = (name: string, description: string, systemPrompt: string, tools: ToolDef[], extra: Partial<AgentSpec> & { poll?: Poll } = {}) => {
    const { poll, ...rest } = extra;
    const out = fileChannel({ file: messagesFile, agent: name, ...(o.log ? { log: o.log } : {}) });
    const channel: Channel = poll ? { deliver: out.deliver, poll } : out;
    descriptions[name] = description;
    agents[name] = host.agent({
      name,
      description,
      inbox: name,
      runtime: loopRuntime({ systemPrompt, complete, transcripts: dirTranscripts(join(dataDir, "sessions", name)) }),
      tools: [ukNowTool, ...tools],
      memory,
      channel,
      approvals: { by: "answer" },
      ...rest,
    });
  };

  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN
      ? googleClient({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: env.GOOGLE_REFRESH_TOKEN }, o.fetch)
      : null;
  const slack = env.SLACK_USER_TOKEN ? slackTools(env.SLACK_USER_TOKEN, o.fetch) : [];

  if (google) {
    const gmail = gmailTools(google);
    const gmailRead = gmail.filter((t) => t.name !== "gmail_create_draft");
    const cal = calendarTools(google);
    const now = o.now ? { now: o.now } : {};
    // Emails that land within a minute of each other are triaged together, in one run and one message.
    add("triage", "Triages new email within minutes and drafts replies", TRIAGE, gmail, { poll: gmailWatch(google, now), pollMs: WATCH.triage, debounceMs: o.triageDebounceMs ?? 60_000 });
    add("prep", "Briefs you 30 minutes before each meeting", PREP, [...cal, ...gmailRead, ...slack], { poll: calendarWatch(google, now), pollMs: WATCH.prep });
    add("brief", "Morning summary of calendar, email and Slack", BRIEF, [...cal, ...gmailRead, ...slack]);
    add("followup", "Drafts nudges for emails that never got a reply", FOLLOWUP, gmail);
    add("weekly", "Friday wrap-up of the week", WEEKLY, [...cal, ...gmailRead, ...slack]);
  } else {
    skipped.push("triage, prep, brief, followup, weekly: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET or GOOGLE_REFRESH_TOKEN is not set (run `bun run google-auth`)");
  }

  if (env.REPO_DIR) {
    const repo = resolve(env.REPO_DIR);
    const slug = env.REPO_SLUG || "strategyflow/claude";
    add("coding", "Turns issues labelled claude into pull requests", CODING(slug), codingTools(repo), {
      policy: { rules: commandRules },
      session: { prepare: async () => ({ workdir: repo }) },
      poll: githubWatch(slug, o.gh ?? ghCli(repo)),
      pollMs: WATCH.coding,
    });
  } else {
    skipped.push("coding: REPO_DIR is not set");
  }
  return { host, agents, dataDir, messagesFile, skipped, descriptions };
}
