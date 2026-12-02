import { JOBS, wire } from "./wiring.ts";
import { DAY_MS, londonToday } from "./time.ts";

const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);
const w = wire(process.env, { log });

for (const s of w.skipped) log(`not started: ${s}`);
if (Object.keys(w.agents).length === 0) {
  log("No agents to run. Fill in .env (see .env.example) and start again.");
  process.exit(1);
}

// One daily timer per job, anchored at today's slot in UK time. Calling schedule() with the same anchor again is a
// no-op, so restarting on the same day keeps a missed run; the next day's start re-anchors it for summer/winter time.
const now = Date.now();
for (const j of JOBS) {
  const agent = w.agents[j.agent];
  if (!agent) continue;
  agent.schedule({
    id: `${j.id}`,
    everyMs: DAY_MS,
    anchor: londonToday(now, j.h, j.m),
    payload: { job: `${j.agent}:${j.id}`, weekdaysOnly: j.weekdaysOnly, note: "Scheduled run. Follow your instructions." },
  });
  log(`${j.agent} scheduled daily at ${String(j.h).padStart(2, "0")}:${String(j.m).padStart(2, "0")} UK${j.weekdaysOnly ? " (skips weekends)" : ""}`);
}

w.host.start();
log(`Running ${Object.keys(w.agents).join(", ")}. Messages go to ${w.messagesFile}. Ctrl-C to stop.`);

const stop = async () => {
  log("stopping…");
  await w.host.stop();
  w.host.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await w.host.stopped;
