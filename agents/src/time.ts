import type { ToolDef } from "@aoa-dev/sdk";

export const TZ = "Europe/London";
export const DAY_MS = 86_400_000;

/** Minutes east of UTC that London is at instant `t` (0 in winter, 60 in summer). */
export function londonOffsetMin(t: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(t))
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!);
  return Math.round((asUtc - Math.floor(t / 60000) * 60000) / 60000);
}

/** The instant that is `h:m` London time on the London calendar day containing `now`. */
export function londonToday(now: number, h: number, m: number): number {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(now)); // YYYY-MM-DD
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, mo - 1, d, h, m);
  // Two passes settle the offset even on the day the clocks change.
  let t = guess - londonOffsetMin(guess) * 60000;
  t = guess - londonOffsetMin(t) * 60000;
  return t;
}

/** London weekday of instant `t`: 0 Sunday … 6 Saturday. */
export function londonWeekday(t: number): number {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short" }).format(new Date(t)));
}

export const ukNowTool: ToolDef = {
  name: "uk_now",
  description: "The current date, weekday and time in the UK. Call it first in every run.",
  schema: { type: "object", properties: {} },
  risk: "low",
  async execute() {
    const now = Date.now();
    const wd = londonWeekday(now);
    return {
      iso: new Date(now).toISOString(),
      uk: new Date(now).toLocaleString("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      weekend: wd === 0 || wd === 6,
    };
  },
};
