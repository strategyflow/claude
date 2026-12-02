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

/**
 * The platform's notification command. The text never becomes script: macOS and Linux take it as arguments, and the
 * Windows script reads it from environment variables.
 */
export function notifyCommand(title: string, body: string, platform: string = process.platform, has: (cmd: string) => boolean = (c) => Bun.which(c) !== null) {
  if (platform === "darwin") return { argv: ["osascript", "-e", "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run", title, body], env: {} };
  if (platform === "linux" && has("notify-send")) return { argv: ["notify-send", "--", title, body], env: {} };
  if (platform === "win32") return { argv: ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WIN_TOAST], env: { AGENT_TITLE: title, AGENT_BODY: body } };
  return null;
}

const WIN_TOAST = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
  "$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$n = $t.GetElementsByTagName('text')",
  "$n.Item(0).AppendChild($t.CreateTextNode($env:AGENT_TITLE)) > $null",
  "$n.Item(1).AppendChild($t.CreateTextNode($env:AGENT_BODY)) > $null",
  "$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($t))",
].join("; ");

async function notify(title: string, body: string): Promise<void> {
  const c = notifyCommand(title, body);
  if (!c) return;
  const p = Bun.spawn(c.argv, { stdout: "ignore", stderr: "ignore", timeout: 10_000, env: { ...process.env, ...c.env } });
  await p.exited;
}
