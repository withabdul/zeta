import { describe, expect, test } from "bun:test";
import { InterruptPolicy, mutedTypes } from "../src";

const at = (h: number, mi = 0) => new Date(2026, 9, 27, h, mi);
const none = new Set<string>();

describe("InterruptPolicy", () => {
  test("default quiet hours 22:00 to 07:00 go over midnight", () => {
    const p = new InterruptPolicy();
    expect(p.isQuiet(at(21, 59))).toBe(false);
    expect(p.isQuiet(at(22))).toBe(true);
    expect(p.isQuiet(at(3))).toBe(true);
    expect(p.isQuiet(at(6, 59))).toBe(true);
    expect(p.isQuiet(at(7))).toBe(false);
  });

  test("quiet hours in one day, and none when start = end", () => {
    expect(new InterruptPolicy({ quietHours: { start: "12:00", end: "13:00" } }).isQuiet(at(12, 30))).toBe(true);
    expect(new InterruptPolicy({ quietHours: { start: "12:00", end: "13:00" } }).isQuiet(at(13))).toBe(false);
    expect(new InterruptPolicy({ quietHours: { start: "00:00", end: "00:00" } }).isQuiet(at(3))).toBe(false);
  });

  test("a bad time throws", () => {
    expect(() => new InterruptPolicy({ quietHours: { start: "25:00", end: "07:00" } })).toThrow("not a time");
    expect(() => new InterruptPolicy({ quietHours: { start: "7am", end: "07:00" } })).toThrow("not a time");
  });

  test("decide", () => {
    const p = new InterruptPolicy({ maxPerHour: 2 });
    const normal = { type: "followup", priority: "normal" as const };
    expect(p.decide(normal, at(10), 0, none)).toBe("send");
    expect(p.decide(normal, at(23), 0, none)).toBe("digest");
    expect(p.decide(normal, at(10), 2, none)).toBe("digest");
    expect(p.decide({ ...normal, priority: "low" }, at(10), 0, none)).toBe("digest");
    expect(p.decide({ ...normal, priority: "urgent" }, at(23), 5, none)).toBe("send");
    expect(p.decide({ ...normal, priority: "urgent" }, at(10), 0, new Set(["followup"]))).toBe("drop");
  });

  test("the digest goes when its oldest notice waited long enough, outside quiet hours, under the limit", () => {
    const p = new InterruptPolicy({ maxPerHour: 2, digestMinutes: 60 });
    const queued = [{ at: at(9).toISOString() }];
    expect(p.digestDue([], at(12), 0)).toBe(false);
    expect(p.digestDue(queued, at(9, 59), 0)).toBe(false);
    expect(p.digestDue(queued, at(10), 0)).toBe(true);
    expect(p.digestDue(queued, at(10), 2)).toBe(false);
    expect(p.digestDue([{ at: at(1).toISOString() }], at(6), 0)).toBe(false);
  });
});

test("mutedTypes reads pref.notify_off.<type>", () => {
  const prefs = new Map([
    ["pref.notify_off.memory_suggestion", "x"],
    ["pref.reply_language", "id"],
  ]);
  expect([...mutedTypes(prefs)]).toEqual(["memory_suggestion"]);
});

test("quiet hours are on the owner's clock", () => {
  // 03:00Z = 23:00 in New York (quiet), 10:00 in Jakarta (not quiet).
  const t = new Date("2026-10-27T03:00:00Z");
  expect(new InterruptPolicy({}, "America/New_York").isQuiet(t)).toBe(true);
  expect(new InterruptPolicy({}, "Asia/Jakarta").isQuiet(t)).toBe(false);
});
