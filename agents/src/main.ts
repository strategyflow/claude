import { JOBS, WATCH, wire } from "./wiring.ts";
import { DAY_MS, londonToday, londonWeekday } from "./time.ts";
import { serveDashboard } from "./web.ts";
import { keepAwake } from "./awake.ts";

const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);
const w = wire(process.env, { log });

for (const s of w.skipped) log(`not started: ${s}`);
if (Object.keys(w.agents).length === 0) {
  log("No agents to run. Fill in .env (see .env.example) and start again.");
  process.exit(1);
}

// Timed agents: one timer each, anchored at this week's slot in UK time. Calling schedule() with the same anchor again
// changes nothing, so a restart keeps a missed run; a later start re-anchors it for summer/winter time.
const now = Date.now();
for (const j of JOBS) {
  const agent = w.agents[j.agent];
  if (!agent) continue;
  const weekly = j.days === "friday";
  const day = weekly ? now + ((5 - londonWeekday(now) + 7) % 7) * DAY_MS : now;
  agent.schedule({
    id: j.id,
    everyMs: weekly ? 7 * DAY_MS : DAY_MS,
    anchor: londonToday(day, j.h, j.m),
    payload: { job: `${j.agent}:${j.id}`, days: j.days, note: "Scheduled run. Follow your instructions." },
  });
  log(`${j.agent}: ${j.days} at ${String(j.h).padStart(2, "0")}:${String(j.m).padStart(2, "0")} UK`);
}
for (const [name, ms] of Object.entries(WATCH)) if (w.agents[name]) log(`${name}: always on, checks every ${ms / 1000}s`);

w.host.start();
const release = keepAwake();
if (release) log("Keeping this computer awake while the agents run.");
const port = Number(process.env.DASHBOARD_PORT || 4777);
const web = serveDashboard(w, port);
log(`Running ${Object.keys(w.agents).join(", ")}. Dashboard: http://127.0.0.1:${web.port}  Messages also go to ${w.messagesFile}.`);

const stop = async () => {
  log("stopping…");
  web.stop();
  release?.();
  await w.host.stop();
  w.host.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await w.host.stopped;
