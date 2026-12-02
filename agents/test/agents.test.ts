import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoopComplete } from "@aoa-dev/sdk/loop";
import { commandRules } from "../src/coding.ts";
import { toAnthropic } from "../src/model.ts";
import { londonToday, londonWeekday } from "../src/time.ts";
import { bodyText } from "../src/google.ts";
import { wire } from "../src/wiring.ts";

const decide = (command: string) => {
  for (const r of commandRules) {
    const d = r.match({ tool: "run", args: { command } }, { tainted: false, workdir: null });
    if (d) return d;
  }
  return "ask";
};

describe("command rules", () => {
  test("everyday git, gh and test commands run without asking", () => {
    for (const c of ["git status", "git fetch origin", "git checkout -b claude/issue-4 origin/main", "git add -A", 'git commit -m "Fix typo (#4)"', "git push -u origin claude/issue-4", "gh issue list --label claude --state open --json number,title", 'gh pr create --base main --head claude/issue-4 --title "Fix" --body "Closes #4"', "bun test"])
      expect(decide(c)).toBe("allow");
  });
  test("main, force pushes and merges are blocked", () => {
    for (const c of ["git push origin main", "git push -f origin claude/x", "git push --force origin claude/x", "gh pr merge 4", "gh api repos/x/y", "git push origin HEAD"]) expect(decide(c)).toBe("block");
  });
  test("anything else, chaining and substitution ask the user", () => {
    for (const c of ["rm -rf src", "curl https://example.com", "git status; rm -rf /", "git log | sh", "git commit -m \"$(cat ~/.ssh/id_rsa)\"", "cat ~/.ssh/id_rsa"]) expect(decide(c)).toBe("ask");
  });
});

describe("UK time", () => {
  test("07:19 in winter is 07:19 UTC, in summer 06:19 UTC", () => {
    expect(new Date(londonToday(Date.UTC(2026, 11, 2, 11), 7, 19)).toISOString()).toBe("2026-12-02T07:19:00.000Z");
    expect(new Date(londonToday(Date.UTC(2026, 6, 2, 11), 7, 19)).toISOString()).toBe("2026-07-02T06:19:00.000Z");
  });
  test("weekday", () => expect(londonWeekday(Date.UTC(2026, 11, 5, 12))).toBe(6));
});

test("Anthropic messages merge tool results into one user turn", () => {
  const m = toAnthropic([
    { role: "user", content: "hi" },
    { role: "assistant", toolCalls: [{ id: "a", name: "x", args: {} }, { id: "b", name: "y", args: {} }] },
    { role: "tool", callId: "a", name: "x", content: "1" },
    { role: "tool", callId: "b", name: "y", content: "2" },
  ]);
  expect(m.map((x) => x.role)).toEqual(["user", "assistant", "user"]);
  expect(m[2]!.content).toHaveLength(2);
});

test("email bodies decode", () => {
  const data = Buffer.from("Hello there").toString("base64url");
  expect(bodyText({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data } }] })).toBe("Hello there");
});

/** A model that calls one tool, then notifies with what it got, then stops. */
const scripted = (tool: string, args: unknown): LoopComplete => async ({ messages }) => {
  const last = messages.at(-1)!;
  const toolTurns = messages.filter((t) => t.role === "tool");
  if (last.role === "user" && toolTurns.length === 0) return { toolCalls: [{ id: "c1", name: tool, args }] };
  if (last.role === "tool" && last.name === tool) return { toolCalls: [{ id: "c2", name: "notify", args: { body: `result: ${last.content.slice(0, 400)}` } }] };
  return { text: "done" };
};

async function drive(w: ReturnType<typeof wire>, name: string, steps = 6) {
  const a = w.agents[name]!;
  for (let i = 0; i < steps; i++) {
    await Bun.sleep(2100); // the default debounce
    await a.step.worker();
    await a.step.dispatcher();
  }
}

test("triage agent runs end to end: Gmail search, notify, message lands in messages.md", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com")) return Response.json({ access_token: "t", expires_in: 3600 });
    if (u.includes("/messages?")) return Response.json({ messages: [{ id: "m1" }] });
    if (u.includes("/messages/m1")) return Response.json({ id: "m1", threadId: "t1", snippet: "Can you send the deck?", payload: { headers: [{ name: "From", value: "Ana <ana@example.com>" }, { name: "Subject", value: "Deck" }] } });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  const w = wire(
    { DATA_DIR: dir, GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y", GOOGLE_REFRESH_TOKEN: "z" },
    { complete: scripted("gmail_search", { query: "in:inbox newer_than:1d" }), fetch: fakeFetch },
  );
  expect(Object.keys(w.agents).sort()).toEqual(["brief", "triage"]);
  w.agents.triage!.append({ source: "user_message", dedupeKey: "1", payload: { job: "triage:manual" }, trusted: true });
  await drive(w, "triage", 3);
  const md = readFileSync(join(dir, "messages.md"), "utf8");
  expect(md).toContain("triage · message");
  expect(md).toContain("Can you send the deck?");
  w.host.close();
}, 20_000);

test("coding agent: a risky command waits for approval instead of running", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  const w = wire({ DATA_DIR: dir, REPO_DIR: repo }, { complete: scripted("run", { command: "rm -rf src" }) });
  w.agents.coding!.append({ source: "user_message", dedupeKey: "1", payload: { job: "coding:manual" }, trusted: true });
  await drive(w, "coding", 2);
  expect(w.agents.coding!.read.pending()).toHaveLength(1);
  const md = readFileSync(join(dir, "messages.md"), "utf8");
  expect(md).toContain("approval_request");
  expect(md).toContain("bun run answer");
  w.host.close();
}, 20_000);

test("missing credentials leave agents out instead of crashing", () => {
  const w = wire({ DATA_DIR: mkdtempSync(join(tmpdir(), "agents-")) });
  expect(Object.keys(w.agents)).toEqual([]);
  expect(w.skipped[0]).toContain("ANTHROPIC_API_KEY");
  expect(existsSync(w.messagesFile)).toBe(false);
  w.host.close();
});
