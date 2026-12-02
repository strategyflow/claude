import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Channel, OutMsg } from "@aoa-dev/sdk";

const marker = (key: string) => `<!-- agent:${key} -->`;

/** Every message is appended to one Markdown file, plus a desktop notification where the platform has one. */
export function fileChannel(o: { file: string; agent: string; log?: (l: string) => void }): Channel {
  return {
    async deliver(m: OutMsg) {
      const mark = marker(m.dedupeKey);
      // Delivered again after a failure: the entry is already there, add nothing.
      if (existsSync(o.file) && readFileSync(o.file, "utf8").includes(mark)) return;
      const lines = [`## ${new Date(m.createdAt).toLocaleString("en-GB", { timeZone: "Europe/London" })} · ${o.agent} · ${m.kind}`, "", m.body.replaceAll("<!-- agent:", "<!-- agent\\:")];
      if (m.kind === "approval_request" && m.callId) {
        lines.push("", `Approve with \`bun run answer ${m.callId} approve\`, or \`bun run answer ${m.callId} deny "reason"\`.`);
      }
      lines.push("", mark, "", "");
      mkdirSync(dirname(o.file), { recursive: true });
      appendFileSync(o.file, lines.join("\n"));
      const title = m.kind === "approval_request" ? `${o.agent} needs your OK` : o.agent;
      await notify(title, m.body.length > 200 ? `${m.body.slice(0, 199)}…` : m.body).catch((e) => o.log?.(`notification failed: ${String(e)}`));
    },
  };
}

/** macOS or Linux desktop notification. Text goes in as arguments, never as script. */
async function notify(title: string, body: string): Promise<void> {
  const argv =
    process.platform === "darwin"
      ? ["osascript", "-e", "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run", title, body]
      : process.platform === "linux" && Bun.which("notify-send")
        ? ["notify-send", "--", title, body]
        : null;
  if (!argv) return;
  const p = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore", timeout: 5000 });
  await p.exited;
}
