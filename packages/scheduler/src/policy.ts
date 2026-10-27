import { wallClock } from "@zeta/core";
import type { Notice, Priority } from "./store";

// Interrupt policy (06): rules in code that decide if a notice goes to the owner now,
// waits for the digest, or does not go. Quiet hours are on the owner's clock.

export interface PolicyConfig {
  /** "HH:MM" on the owner's clock. Outside the quiet hours, all notices can go; inside them, only urgent ones. */
  quietHours?: { start: string; end: string };
  /** Messages to the owner per hour. Urgent notices go also when the limit is reached. */
  maxPerHour?: number;
  /** A notice waits in the digest at most this long, when the quiet hours and the rate limit let the digest go. */
  digestMinutes?: number;
}

export const DEFAULT_POLICY: Required<PolicyConfig> = {
  quietHours: { start: "22:00", end: "07:00" },
  maxPerHour: 4,
  digestMinutes: 60,
};

export type Delivery = "send" | "digest" | "drop";

/** Owner preference subjects that mute an event type (04): pref.notify_off.<type>. */
export const MUTE_PREFIX = "pref.notify_off.";

/** Event types: lowercase letters, digits and "_", so a type is also a memory subject segment. */
export const EVENT_TYPE = /^[a-z0-9_]+$/;

/** Muted event types from the owner's preferences. */
export function mutedTypes(prefs: ReadonlyMap<string, string>): Set<string> {
  return new Set([...prefs.keys()].filter((k) => k.startsWith(MUTE_PREFIX)).map((k) => k.slice(MUTE_PREFIX.length)));
}

function minutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  const h = Number(m?.[1]);
  const min = Number(m?.[2]);
  if (!m || h > 23 || min > 59) throw new Error(`quiet hours: "${hhmm}" is not a time (use HH:MM)`);
  return h * 60 + min;
}

export class InterruptPolicy {
  readonly maxPerHour: number;
  readonly digestMinutes: number;
  private readonly quiet: { start: number; end: number };

  /** timeZone: the owner's IANA zone. Undefined = the system zone. */
  constructor(
    config: PolicyConfig = {},
    private readonly timeZone?: string,
  ) {
    const c = { ...DEFAULT_POLICY, ...config };
    this.quiet = { start: minutes(c.quietHours.start), end: minutes(c.quietHours.end) };
    this.maxPerHour = c.maxPerHour;
    this.digestMinutes = c.digestMinutes;
  }

  isQuiet(now: Date): boolean {
    const w = wallClock(now, this.timeZone);
    const m = w.hour * 60 + w.minute;
    const { start, end } = this.quiet;
    if (start === end) return false;
    return start < end ? m >= start && m < end : m >= start || m < end;
  }

  decide(n: { type: string; priority: Priority }, now: Date, sentLastHour: number, muted: ReadonlySet<string>): Delivery {
    if (muted.has(n.type)) return "drop";
    if (n.priority === "urgent") return "send";
    if (this.isQuiet(now) || n.priority === "low" || sentLastHour >= this.maxPerHour) return "digest";
    return "send";
  }

  /** The digest goes when its oldest notice waited digestMinutes, outside the quiet hours, under the rate limit. */
  digestDue(queued: Pick<Notice, "at">[], now: Date, sentLastHour: number): boolean {
    const oldest = queued[0];
    if (!oldest || this.isQuiet(now) || sentLastHour >= this.maxPerHour) return false;
    return now.getTime() - new Date(oldest.at).getTime() >= this.digestMinutes * 60_000;
  }
}
