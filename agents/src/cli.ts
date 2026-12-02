import { readFileSync, existsSync } from "node:fs";
import { wire } from "./wiring.ts";

const [cmd, ...args] = process.argv.slice(2);
const w = wire(process.env);
const names = Object.keys(w.agents);
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};

switch (cmd) {
  case "messages": {
    // The newest messages from messages.md (default 10).
    const n = Number(args[0] ?? 10);
    if (!existsSync(w.messagesFile)) {
      console.log("No messages yet.");
      break;
    }
    const entries = readFileSync(w.messagesFile, "utf8").split(/\n(?=## )/).filter((e) => e.startsWith("## "));
    console.log(entries.slice(-n).map((e) => e.replace(/<!-- agent:.*?-->/g, "").trim()).join("\n\n"));
    break;
  }
  case "status": {
    const serving = w.host.serving();
    console.log(serving ? `Running (pid ${serving.pid}) since ${new Date(serving.since).toLocaleString("en-GB")}` : "Not running. Start it with `bun start`.");
    for (const s of w.skipped) console.log(`Not set up: ${s}`);
    for (const name of names) {
      const a = w.agents[name]!;
      const pending = a.read.pending();
      console.log(`\n${name}: ${pending.length ? `${pending.length} waiting for your answer` : "nothing waiting on you"}`);
      for (const p of pending) console.log(`  ${p.callId}  ${JSON.stringify(p).slice(0, 160)}`);
    }
    break;
  }
  case "answer": {
    const [callId, verdict, ...why] = args;
    if (!callId || (verdict !== "approve" && verdict !== "deny")) fail('Usage: bun run answer <call id> approve|deny ["reason"]');
    const agent = names.map((n) => w.agents[n]!).find((a) => a.read.pending().some((p) => p.callId === callId));
    if (!agent) fail(`Nothing is waiting on call ${callId}. See \`bun run status\`.`);
    agent!.answer(callId as never, { verdict: verdict as "approve" | "deny", ...(why.length ? { text: why.join(" ") } : {}), via: "cli" });
    console.log(`${verdict === "approve" ? "Approved" : "Denied"}. ${agent!.name} picks it up in a few seconds.`);
    break;
  }
  case "run":
  case "send": {
    const [name, ...text] = args;
    const agent = name ? w.agents[name] : undefined;
    if (!agent) fail(`Usage: bun run ${cmd === "run" ? "run-now" : "send"} <${names.join("|")}>${cmd === "send" ? ' "message"' : ""}`);
    const body = cmd === "run" ? { job: `${name}:manual`, weekdaysOnly: false, note: "Run now, requested by the user." } : { text: text.join(" ") };
    agent!.append({ source: "user_message", dedupeKey: crypto.randomUUID(), payload: body, trusted: true });
    console.log(w.host.serving() ? `Sent to ${name}.` : `Queued for ${name}; it runs when you start the agents with \`bun start\`.`);
    break;
  }
  default:
    console.log(`Commands:
  bun start                          run the agents (leave it running)
  bun run messages [n]               the last n messages (default 10)
  bun run status                     what is running and what waits for you
  bun run answer <id> approve|deny   answer an approval request
  bun run run-now <agent>            run an agent now (${names.join(", ") || "none set up"})
  bun run send <agent> "message"     give an agent an instruction`);
}
w.host.close();
