import { describe, expect, test } from "bun:test";
import { checkTimeZone, formatDayTime, formatMinute, fromWallClock, offsetText, parseOwnerTime, wallClock } from "../src";

// Explicit zones, so the tests do not depend on the system zone.
const NY = "America/New_York";
const JKT = "Asia/Jakarta";

describe("zone", () => {
  test("checkTimeZone accepts IANA names and rejects others", () => {
    expect(checkTimeZone(NY)).toBe(NY);
    expect(() => checkTimeZone("Mars/Base")).toThrow('time zone "Mars/Base" is not known');
  });

  test("wallClock gives the owner's date, not the machine's", () => {
    const t = new Date("2026-10-27T03:00:00Z");
    expect(wallClock(t, NY)).toEqual({ year: 2026, month: 10, day: 26, hour: 23, minute: 0, second: 0, weekday: 1 });
    expect(wallClock(t, JKT)).toMatchObject({ day: 27, hour: 10, weekday: 2 });
  });

  test("offsets, also with summer time and half hours", () => {
    expect(offsetText(new Date("2026-10-27T00:00:00Z"), JKT)).toBe("+07:00");
    expect(offsetText(new Date("2026-10-27T00:00:00Z"), NY)).toBe("-04:00");
    expect(offsetText(new Date("2026-11-02T00:00:00Z"), NY)).toBe("-05:00");
    expect(offsetText(new Date("2026-11-02T00:00:00Z"), "Asia/Kolkata")).toBe("+05:30");
  });

  test("fromWallClock: normal, a time that comes two times, a time that the clock skips", () => {
    expect(fromWallClock({ year: 2026, month: 10, day: 28, hour: 8, minute: 0 }, NY).toISOString()).toBe("2026-10-28T12:00:00.000Z");
    // 2026-11-01 01:30 comes two times in New York: the first one (EDT).
    expect(fromWallClock({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, NY).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    // 2027-03-14 02:30 does not exist in New York: it moves to 03:30 EDT.
    expect(fromWallClock({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, NY).toISOString()).toBe("2027-03-14T07:30:00.000Z");
  });

  test("format", () => {
    const t = new Date("2026-10-25T07:03:00Z");
    expect(formatDayTime(t, JKT)).toBe("2026-10-25 Sun 14:03 +07:00");
    expect(formatDayTime(t, NY)).toBe("2026-10-25 Sun 03:03 -04:00");
    expect(formatMinute(t, NY)).toBe("2026-10-25 03:03");
  });

  test("parseOwnerTime: owner's clock without an offset, exact with one", () => {
    expect(parseOwnerTime("2026-10-28T08:00", NY)?.toISOString()).toBe("2026-10-28T12:00:00.000Z");
    expect(parseOwnerTime("2026-10-28 08:00", JKT)?.toISOString()).toBe("2026-10-28T01:00:00.000Z");
    expect(parseOwnerTime("2026-10-28T08:00+07:00", NY)?.toISOString()).toBe("2026-10-28T01:00:00.000Z");
    expect(parseOwnerTime("2026-10-28T08:00:00Z", NY)?.toISOString()).toBe("2026-10-28T08:00:00.000Z");
    expect(parseOwnerTime("2026-11-31T08:00", NY)).toBeUndefined();
    expect(parseOwnerTime("2026-10-28T24:00", NY)).toBeUndefined();
    expect(parseOwnerTime("tomorrow 8am", NY)).toBeUndefined();
  });
});
