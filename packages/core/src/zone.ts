// The owner's time zone (IANA name, for example "America/New_York"). The owner can be in another
// zone than the machine that runs Zeta, so dates for the owner never use the system zone directly.

/** Date and time on the owner's clock. month 1-12; weekday 0 = Sunday. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const formats = new Map<string, Intl.DateTimeFormat>();

/** The zone of the system. */
export const systemTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The IANA name, or an error for a name that the runtime does not know. */
export function checkTimeZone(tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    throw new Error(`time zone "${tz}" is not known: use an IANA name, for example "Asia/Jakarta" or "America/New_York"`);
  }
}

function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    formats.set(tz, f);
  }
  return f;
}

/** The date and time of `d` in the zone. Undefined zone = the system zone. */
export function wallClock(d: Date, tz = systemTimeZone()): WallClock {
  const parts: Record<string, string> = {};
  for (const p of format(tz).formatToParts(d)) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS.indexOf(parts.weekday!),
  };
}

/** Minutes that the zone is ahead of UTC at `d`. */
export function offsetMinutes(d: Date, tz?: string): number {
  const w = wallClock(d, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}

/**
 * The time for a date and time on the clock of the zone. A time that the clock skips (summer
 * time starts) moves forward by the gap; a time that comes two times (summer time ends) is the first one.
 */
export function fromWallClock(w: Omit<WallClock, "weekday" | "second"> & { second?: number }, tz?: string): Date {
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second ?? 0);
  // The offset near the time, and the offset at the first guess: around a change they differ.
  const a = asUtc - offsetMinutes(new Date(asUtc), tz) * 60_000;
  const b = asUtc - offsetMinutes(new Date(a), tz) * 60_000;
  const matching = [a, b].filter((t) => wallMatches(t, w, tz));
  return new Date(matching.length ? Math.min(...matching) : Math.max(a, b));
}

function wallMatches(t: number, w: { year: number; month: number; day: number; hour: number; minute: number }, tz?: string): boolean {
  const c = wallClock(new Date(t), tz);
  return c.year === w.year && c.month === w.month && c.day === w.day && c.hour === w.hour && c.minute === w.minute;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** "+07:00" */
export function offsetText(d: Date, tz?: string): string {
  const off = offsetMinutes(d, tz);
  return `${off < 0 ? "-" : "+"}${p2(Math.floor(Math.abs(off) / 60))}:${p2(Math.abs(off) % 60)}`;
}

/** "2026-10-27 14:03" in the zone. */
export function formatMinute(d: Date, tz?: string): string {
  const w = wallClock(d, tz);
  return `${w.year}-${p2(w.month)}-${p2(w.day)} ${p2(w.hour)}:${p2(w.minute)}`;
}

/** "2026-10-25 Sun 14:03 +07:00" in the zone. */
export function formatDayTime(d: Date, tz?: string): string {
  const w = wallClock(d, tz);
  return `${w.year}-${p2(w.month)}-${p2(w.day)} ${WEEKDAYS[w.weekday]} ${p2(w.hour)}:${p2(w.minute)} ${offsetText(d, tz)}`;
}

/**
 * A time from the owner: "YYYY-MM-DDTHH:MM[:SS]" is on the owner's clock; with "Z" or an offset
 * like "+07:00" it is exact. Undefined for text in another form.
 */
export function parseOwnerTime(text: string, tz?: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/.exec(text.trim());
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s, zone] = m;
  if (zone) {
    const t = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}${zone}`);
    return Number.isNaN(t.getTime()) ? undefined : t;
  }
  const w = { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h), minute: Number(mi), second: Number(s ?? 0) };
  if (w.month < 1 || w.month > 12 || w.day < 1 || w.day > 31 || w.hour > 23 || w.minute > 59 || w.second > 59) return undefined;
  // A day that the month does not have (31 Nov) is not valid.
  if (new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDate() !== w.day) return undefined;
  return fromWallClock(w, tz);
}
