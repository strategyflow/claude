import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHost, dirMemory, sqliteStore, type Agent, type Host, type ToolDef } from "@aoa-dev/sdk";
import { dirTranscripts, loopRuntime, type LoopComplete } from "@aoa-dev/sdk/loop";
import { fileChannel } from "./channel.ts";
import { codingTools, commandRules } from "./coding.ts";
import { calendarTools, gmailTools, googleClient } from "./google.ts";
import { claude } from "./model.ts";
import { BRIEF, CODING, TRIAGE } from "./prompts.ts";
import { slackTools } from "./slack.ts";
import { ukNowTool } from "./time.ts";

/** When each agent wakes, in UK time. Edit these and restart to change a schedule. */
export const JOBS = [
  { agent: "brief", id: "morning", h: 7, m: 19, weekdaysOnly: true },
  { agent: "triage", id: "morning", h: 8, m: 48, weekdaysOnly: true },
  { agent: "triage", id: "midday", h: 12, m: 48, weekdaysOnly: true },
  { agent: "triage", id: "evening", h: 17, m: 48, weekdaysOnly: true },
  { agent: "coding", id: "morning", h: 9, m: 47, weekdaysOnly: false },
  { agent: "coding", id: "midday", h: 12, m: 47, weekdaysOnly: false },
  { agent: "coding", id: "evening", h: 18, m: 47, weekdaysOnly: false },
] as const;

export type Env = Record<string, string | undefined>;
export type Wired = { host: Host; agents: Record<string, Agent>; dataDir: string; messagesFile: string; skipped: string[] };

/**
 * Builds the host and its agents from the environment. An agent whose credentials are missing is left out and named
 * in `skipped`, so the others still run. `complete` and `fetch` can be swapped in tests.
 */
export function wire(env: Env, o: { complete?: LoopComplete; fetch?: typeof fetch; log?: (l: string) => void } = {}): Wired {
  const dataDir = resolve(env.DATA_DIR ?? ".aoa");
  mkdirSync(dataDir, { recursive: true });
  const messagesFile = join(dataDir, "messages.md");
  const host = createHost({ store: sqliteStore(join(dataDir, "agents.db")), ...(o.log ? { log: o.log } : {}) });
  const complete =
    o.complete ??
    (env.ANTHROPIC_API_KEY ? claude({ apiKey: env.ANTHROPIC_API_KEY, model: env.CLAUDE_MODEL || "claude-sonnet-5-5", ...(o.fetch ? { fetch: o.fetch } : {}) }) : null);
  const skipped: string[] = [];
  const agents: Record<string, Agent> = {};
  if (!complete) {
    skipped.push("all agents: ANTHROPIC_API_KEY is not set");
    return { host, agents, dataDir, messagesFile, skipped };
  }

  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN
      ? googleClient({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: env.GOOGLE_REFRESH_TOKEN }, o.fetch)
      : null;
  const slack = env.SLACK_USER_TOKEN ? slackTools(env.SLACK_USER_TOKEN, o.fetch) : [];

  const add = (name: string, description: string, systemPrompt: string, tools: ToolDef[], extra: Partial<Parameters<Host["agent"]>[0]> = {}) => {
    agents[name] = host.agent({
      name,
      description,
      inbox: name,
      runtime: loopRuntime({ systemPrompt, complete, transcripts: dirTranscripts(join(dataDir, "sessions", name)) }),
      tools: [ukNowTool, ...tools],
      memory: dirMemory(join(dataDir, "memory", name)),
      channel: fileChannel({ file: messagesFile, agent: name, ...(o.log ? { log: o.log } : {}) }),
      approvals: { by: "answer" },
      ...extra,
    });
  };

  if (google) {
    const api = google;
    add("triage", "sorts new email and drafts replies", TRIAGE, gmailTools(api));
    add("brief", "morning summary of calendar, email and Slack", BRIEF, [...calendarTools(api), ...gmailTools(api).filter((t) => t.name !== "gmail_create_draft"), ...slack]);
  } else {
    skipped.push("triage and brief: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET or GOOGLE_REFRESH_TOKEN is not set (run `bun run google-auth`)");
  }

  if (env.REPO_DIR) {
    const repo = resolve(env.REPO_DIR);
    add("coding", "works GitHub issues labelled claude into pull requests", CODING(env.REPO_SLUG || "strategyflow/claude"), codingTools(repo), {
      policy: { rules: commandRules },
      session: { prepare: async () => ({ workdir: repo }) },
    });
  } else {
    skipped.push("coding: REPO_DIR is not set");
  }
  return { host, agents, dataDir, messagesFile, skipped };
}
