import type { NewEvent } from "@aoa-dev/sdk";
import type { GoogleApi } from "./google.ts";

/** What a watcher returns to the kernel: new events, and where to pick up next time. */
export type Poll = (cursor: string | null) => Promise<{ events: NewEvent[]; cursor: string }>;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
type Header = { name: string; value: string };
type GMeta = { id: string; threadId: string; snippet?: string; internalDate?: string; payload?: { headers?: Header[] } };
const hdr = (m: GMeta, n: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";

/**
 * New mail in the Primary inbox tab since the last poll (promotions, social and updates are skipped before any model
 * sees them, so newsletters cost nothing). The first poll starts from now rather than triaging the whole inbox.
 */
export function gmailWatch(api: GoogleApi, o: { now?: () => number; max?: number } = {}): Poll {
  const now = o.now ?? Date.now;
  return async (cursor) => {
    if (cursor === null) return { events: [], cursor: String(Math.floor(now() / 1000)) };
    const since = Number(cursor);
    const q = `in:inbox category:primary after:${since}`;
    const list = await api<{ messages?: { id: string }[] }>(`${GMAIL}/messages?${new URLSearchParams({ q, maxResults: String(o.max ?? 50) })}`);
    const events: NewEvent[] = [];
    let newest = since;
    for (const { id } of list.messages ?? []) {
      const m = await api<GMeta>(`${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
      const at = Math.floor(Number(m.internalDate ?? 0) / 1000);
      if (at < since) continue;
      newest = Math.max(newest, at);
      events.push({
        source: "gmail",
        dedupeKey: m.id,
        trusted: false,
        payload: { kind: "new_email", messageId: m.id, threadId: m.threadId, from: hdr(m, "from"), subject: hdr(m, "subject"), date: hdr(m, "date"), snippet: m.snippet ?? "" },
      });
    }
    return { events, cursor: String(newest) };
  };
}

/**
 * Open issues labelled `claude`, each once: its own thread, so the coding agent keeps one session per issue. Picks up
 * issues that were already labelled when the app starts.
 */
export function githubWatch(repo: string, gh: (args: string[]) => Promise<string>): Poll {
  return async () => {
    type Issue = { number: number; title: string; body: string | null; html_url: string; user?: { login: string }; pull_request?: unknown };
    const raw = await gh(["api", `repos/${repo}/issues?labels=claude&state=open&sort=created&direction=asc&per_page=50`]);
    const issues = (JSON.parse(raw) as Issue[]).filter((i) => !i.pull_request);
    return {
      cursor: "-",
      events: issues.map((i) => ({
        source: "github",
        dedupeKey: `${repo}#${i.number}`,
        thread: `github:${repo}#${i.number}`,
        trusted: false,
        payload: { kind: "labelled_issue", repo, number: i.number, title: i.title, body: (i.body ?? "").slice(0, 6000), url: i.html_url, author: i.user?.login },
      })),
    };
  };
}

/** Meetings with other people that start 15–45 minutes from now; each meeting once per start time. */
export function calendarWatch(api: GoogleApi, o: { now?: () => number } = {}): Poll {
  const now = o.now ?? Date.now;
  return async () => {
    const t = now();
    type Ev = {
      id: string;
      summary?: string;
      status?: string;
      start?: { dateTime?: string };
      attendees?: { email: string; self?: boolean; responseStatus?: string; displayName?: string }[];
      description?: string;
      hangoutLink?: string;
    };
    const r = await api<{ items?: Ev[] }>(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?${new URLSearchParams({
        timeMin: new Date(t + 15 * 60_000).toISOString(),
        timeMax: new Date(t + 45 * 60_000).toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
      })}`,
    );
    const events: NewEvent[] = [];
    for (const e of r.items ?? []) {
      const start = e.start?.dateTime;
      if (!start || e.status === "cancelled") continue; // all-day events have only a date
      const me = e.attendees?.find((a) => a.self);
      const others = (e.attendees ?? []).filter((a) => !a.self);
      if (others.length === 0 || me?.responseStatus === "declined") continue;
      const startMs = Date.parse(start);
      if (startMs < t + 15 * 60_000 || startMs > t + 45 * 60_000) continue;
      events.push({
        source: "calendar",
        dedupeKey: `${e.id}@${start}`,
        trusted: false,
        payload: {
          kind: "meeting_soon",
          title: e.summary ?? "(no title)",
          start,
          attendees: others.map((a) => ({ name: a.displayName, email: a.email })),
          description: (e.description ?? "").slice(0, 2000),
          video: Boolean(e.hangoutLink),
        },
      });
    }
    return { events, cursor: "-" };
  };
}

/** Runs the GitHub CLI in `cwd` and returns its output, throwing with its error text on failure. */
export function ghCli(cwd: string) {
  return async (args: string[]) => {
    const p = Bun.spawn(["gh", ...args], { cwd, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`gh ${args[0]} failed: ${err.trim() || code}`);
    return out;
  };
}
