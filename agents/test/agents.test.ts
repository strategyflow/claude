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

async function drive(w: ReturnType<typeof wire>, name: string, steps = 6, wait = 2100) {
  const a = w.agents[name]!;
  for (let i = 0; i < steps; i++) {
    await Bun.sleep(wait); // the debounce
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
    { complete: scripted("gmail_search", { query: "in:inbox newer_than:1d" }), fetch: fakeFetch, triageDebounceMs: 2000 },
  );
  expect(Object.keys(w.agents).sort()).toEqual(["brief", "followup", "prep", "triage", "weekly"]);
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

describe("watchers", () => {
  const meta = (id: string, at: number, subject: string) =>
    Response.json({ id, threadId: `t-${id}`, internalDate: String(at * 1000), snippet: subject, payload: { headers: [{ name: "From", value: "Ana <ana@example.com>" }, { name: "Subject", value: subject }] } });

  test("gmail: first poll starts from now, later polls return new mail once each", async () => {
    let clock = 1_000_000;
    const queries: string[] = [];
    const f = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("oauth2")) return Response.json({ access_token: "t", expires_in: 3600 });
      if (u.includes("/messages?")) {
        queries.push(decodeURIComponent(u));
        return Response.json({ messages: [{ id: "a" }, { id: "b" }] });
      }
      if (u.includes("/messages/a")) return meta("a", 1_000_050, "Invoice");
      if (u.includes("/messages/b")) return meta("b", 999_000, "Old one");
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const { gmailWatch } = await import("../src/watchers.ts");
    const { googleClient } = await import("../src/google.ts");
    const poll = gmailWatch(googleClient({ clientId: "x", clientSecret: "y", refreshToken: "z" }, f), { now: () => clock * 1000 });
    const first = await poll(null);
    expect(first.events).toHaveLength(0);
    expect(first.cursor).toBe("1000000");
    const second = await poll(first.cursor);
    expect(queries.at(-1)).toContain("q=in:inbox+category:primary+after:1000000");
    expect(second.events.map((e) => e.dedupeKey)).toEqual(["a"]);
    expect(second.events[0]!.trusted).toBe(false);
    expect(second.cursor).toBe("1000050");
  });

  test("github: labelled open issues become one thread each, pull requests are skipped", async () => {
    const { githubWatch } = await import("../src/watchers.ts");
    const poll = githubWatch("o/r", async () =>
      JSON.stringify([{ number: 3, title: "Add login", body: "x", html_url: "u" }, { number: 4, title: "PR", body: "", html_url: "u", pull_request: {} }]),
    );
    const r = await poll(null);
    expect(r.events.map((e) => e.thread)).toEqual(["github:o/r#3"]);
  });

  test("calendar: only meetings with others, starting 15–45 minutes out", async () => {
    const now = Date.UTC(2026, 11, 3, 9, 0);
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    const f = (async (url: string | URL | Request) => {
      if (String(url).includes("oauth2")) return Response.json({ access_token: "t", expires_in: 3600 });
      return Response.json({
        items: [
          { id: "1", summary: "Ana sync", start: { dateTime: at(30) }, attendees: [{ email: "me@x", self: true }, { email: "ana@x" }] },
          { id: "2", summary: "Focus", start: { dateTime: at(30) }, attendees: [{ email: "me@x", self: true }] },
          { id: "3", summary: "Declined", start: { dateTime: at(30) }, attendees: [{ email: "me@x", self: true, responseStatus: "declined" }, { email: "b@x" }] },
          { id: "4", summary: "Holiday", start: { date: "2026-12-03" } },
        ],
      });
    }) as typeof fetch;
    const { calendarWatch } = await import("../src/watchers.ts");
    const { googleClient } = await import("../src/google.ts");
    const r = await calendarWatch(googleClient({ clientId: "x", clientSecret: "y", refreshToken: "z" }, f), { now: () => now })(null);
    expect(r.events.map((e) => (e.payload as { title: string }).title)).toEqual(["Ana sync"]);
  });
});

test("coding agent wakes on a labelled issue by itself and messages back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  const gh = async () => JSON.stringify([{ number: 9, title: "Fix typo", body: "README typo", html_url: "u" }]);
  const w = wire({ DATA_DIR: dir, REPO_DIR: repo }, { complete: scripted("uk_now", {}), gh });
  const a = w.agents.coding!;
  expect((await a.step.poller()).accepted).toBe(1);
  expect((await a.step.poller()).accepted).toBe(0); // the same issue is not picked up twice
  await drive(w, "coding", 2);
  expect(readFileSync(join(dir, "messages.md"), "utf8")).toContain("coding · message");
  w.host.close();
}, 20_000);

test("dashboard: shows agents, runs one, refuses changes without its header or from another host", async () => {
  const { serveDashboard } = await import("../src/web.ts");
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  const w = wire({ DATA_DIR: dir, REPO_DIR: mkdtempSync(join(tmpdir(), "repo-")) }, { complete: scripted("uk_now", {}), gh: async () => "[]" });
  const srv = serveDashboard(w, 0);
  const base = `http://127.0.0.1:${srv.port}`;
  expect(await (await fetch(base)).text()).toContain("Your agents");
  const s = (await (await fetch(`${base}/api/state`)).json()) as { agents: { name: string }[] };
  expect(s.agents.map((a) => a.name)).toEqual(["coding"]);
  expect((await fetch(`${base}/api/run`, { method: "POST", body: JSON.stringify({ agent: "coding" }) })).status).toBe(404);
  expect((await fetch(`${base}/api/state`, { headers: { host: "evil.example" } })).status).toBe(403);
  const ok = await fetch(`${base}/api/run`, { method: "POST", headers: { "x-agents": "1", "content-type": "application/json" }, body: JSON.stringify({ agent: "coding" }) });
  expect(ok.status).toBe(200);
  expect(w.agents.coding!.read.events().some((e) => e.source === "user_message")).toBe(true);
  srv.stop(true);
  w.host.close();
});

describe("Windows", () => {
  test("commands run in PowerShell on Windows and bash elsewhere", async () => {
    const { shellArgv } = await import("../src/coding.ts");
    expect(shellArgv("git status", "win32")).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "git status"]);
    expect(shellArgv("git status", "linux")).toEqual(["bash", "-lc", "git status"]);
  });
  test("PowerShell bracket expressions are never allowed without asking", () => {
    for (const c of ["git status (Remove-Item -Recurse src)", "git log {rm x}", "gh issue view 3 @(1)"]) expect(decide(c)).not.toBe("allow");
    expect(decide('git commit -m "Fix login (#3)"')).toBe("allow");
  });
  test("notifications pass the text as environment variables, never inside the script", async () => {
    const { notifyCommand } = await import("../src/channel.ts");
    const c = notifyCommand("triage", "'; Remove-Item C:\\ -Recurse; '", "win32")!;
    expect(c.argv.join(" ")).not.toContain("Remove-Item");
    expect(c.env.AGENT_BODY).toContain("Remove-Item");
    expect(notifyCommand("t", "b", "linux", () => false)).toBeNull();
  });
  test("keep-awake waits on this process", async () => {
    const { awakeArgv } = await import("../src/awake.ts");
    expect(awakeArgv("win32", 1234)!.at(-1)).toContain("Wait-Process -Id 1234");
    expect(awakeArgv("darwin", 1234)).toEqual(["caffeinate", "-is", "-w", "1234"]);
    expect(awakeArgv("linux", 1234)).toBeNull();
  });
});

test("repo paths can't escape the repo", async () => {
  const { inside } = await import("../src/coding.ts");
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  expect(await inside(repo, "src/a.ts")).toBe(join(repo, "src/a.ts"));
  for (const p of ["../x", "/etc/passwd", ".git/config", ".GIT/config"]) await expect(inside(repo, p)).rejects.toThrow();
});
