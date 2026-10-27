import { fromWallClock, wallClock } from "@zeta/core";

// Five-field cron (06): minute hour day-of-month month day-of-week, on the owner's clock.
// Each field: "*", a number, a range "a-b", a list "a,b", and a step "*/n", "a-b/n" or "a/n".

export interface Cron {
  /** The expression with single spaces. */
  expr: string;
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  /** 0 = Sunday. 7 in the expression is also Sunday. */
  dow: Set<number>;
  /** A field that starts with "*". When both day fields have a restriction, a day matches one of them (standard cron). */
  domStar: boolean;
  dowStar: boolean;
}

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 },
] as const;

const DAY_MS = 24 * 60 * 60_000;
/** Search limit of nextRun. Covers a leap day (29 Feb) on a given day of the week. */
const SEARCH_MS = 30 * 366 * DAY_MS;

export function parseCron(expr: string): Cron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron "${expr}": needs 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}`);
  }
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]!, expr)) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  const c: Cron = {
    expr: parts.join(" "),
    minute,
    hour,
    dom,
    month,
    dow: new Set([...dow].map((d) => d % 7)),
    domStar: parts[2]!.startsWith("*"),
    dowStar: parts[4]!.startsWith("*"),
  };
  if (!nextRun(c, new Date())) throw new Error(`cron "${expr}": no date matches`);
  return c;
}

function parseField(text: string, f: (typeof FIELDS)[number], expr: string): Set<number> {
  const bad = (why: string) => new Error(`cron "${expr}": ${f.name} "${text}": ${why}`);
  const out = new Set<number>();
  for (const item of text.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw bad("use *, a number, a-b, a,b or a step /n");
    const [, range, stepText] = m;
    const step = stepText === undefined ? 1 : Number(stepText);
    let lo: number = f.min;
    let hi: number = f.max;
    if (range !== "*") {
      const [a, b] = range!.split("-").map(Number) as [number, number | undefined];
      lo = a;
      // "a/n" runs from a to the end of the field.
      hi = b ?? (stepText === undefined ? a : f.max);
    }
    if (step < 1) throw bad("the step must be 1 or more");
    if (lo < f.min || hi > f.max) throw bad(`values must be ${f.min}-${f.max}`);
    if (lo > hi) throw bad("the range start is after its end");
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** `d` is a clock time in a UTC Date: its UTC fields are the fields on the zone's clock. */
function dayMatches(c: Cron, d: Date): boolean {
  const dom = c.dom.has(d.getUTCDate());
  const dow = c.dow.has(d.getUTCDay());
  return c.domStar || c.dowStar ? dom && dow : dom || dow;
}

/**
 * The first matching minute after `after`, on the clock of the zone (undefined = the system zone).
 * Undefined when no date matches.
 */
export function nextRun(c: Cron, after: Date, tz?: string): Date | undefined {
  // Search on the clock (no summer time steps), then change the match to a real time.
  const w = wallClock(after, tz);
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute + 1));
  const limit = d.getTime() + SEARCH_MS;
  while (d.getTime() <= limit) {
    if (!c.month.has(d.getUTCMonth() + 1)) {
      d.setUTCMonth(d.getUTCMonth() + 1, 1);
      d.setUTCHours(0, 0, 0, 0);
    } else if (!dayMatches(c, d)) {
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0, 0, 0);
    } else if (!c.hour.has(d.getUTCHours())) {
      d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0);
    } else if (!c.minute.has(d.getUTCMinutes())) {
      d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);
    } else {
      const t = fromWallClock({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() }, tz);
      // Around a summer time change, a clock time can map to a time that is not after `after`.
      if (t.getTime() > after.getTime()) return t;
      d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);
    }
  }
  return undefined;
}
