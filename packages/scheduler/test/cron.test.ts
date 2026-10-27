import { describe, expect, test } from "bun:test";
import { nextRun, parseCron } from "../src";

// Local time, so the tests do not depend on the system time zone.
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const next = (expr: string, after: Date) => nextRun(parseCron(expr), after);

describe("parseCron", () => {
  test("needs 5 fields", () => {
    expect(() => parseCron("0 8 * *")).toThrow("needs 5 fields");
  });

  test("rejects values out of range and bad syntax", () => {
    expect(() => parseCron("60 * * * *")).toThrow("minute");
    expect(() => parseCron("0 24 * * *")).toThrow("hour");
    expect(() => parseCron("0 0 0 * *")).toThrow("day of month");
    expect(() => parseCron("0 0 * 13 *")).toThrow("month");
    expect(() => parseCron("0 0 * * 8")).toThrow("day of week");
    expect(() => parseCron("*/0 * * * *")).toThrow("step");
    expect(() => parseCron("5-1 * * * *")).toThrow("range start");
    expect(() => parseCron("mon * * * *")).toThrow("use *");
  });

  test("rejects a date that never comes", () => {
    expect(() => parseCron("0 0 30 2 *")).toThrow("no date matches");
  });

  test("keeps a clean expression; 7 is Sunday", () => {
    const c = parseCron("  0   8 * *  7 ");
    expect(c.expr).toBe("0 8 * * 7");
    expect([...c.dow]).toEqual([0]);
  });

  test("lists, ranges and steps", () => {
    expect([...parseCron("1,5-7 * * * *").minute]).toEqual([1, 5, 6, 7]);
    expect([...parseCron("5/20 * * * *").minute]).toEqual([5, 25, 45]);
    expect([...parseCron("0 9-17/4 * * *").hour]).toEqual([9, 13, 17]);
  });
});

describe("nextRun", () => {
  test("weekdays at 08:00: after Friday 09:00 comes Monday 08:00", () => {
    expect(next("0 8 * * 1-5", at(2026, 10, 30, 9))).toEqual(at(2026, 11, 2, 8));
  });

  test("always after the given time, also on a match", () => {
    expect(next("*/15 * * * *", at(2026, 10, 27, 10, 7))).toEqual(at(2026, 10, 27, 10, 15));
    expect(next("*/15 * * * *", at(2026, 10, 27, 10, 15))).toEqual(at(2026, 10, 27, 10, 30));
  });

  test("seconds do not count", () => {
    const after = new Date(2026, 9, 27, 10, 14, 59, 500);
    expect(next("* * * * *", after)).toEqual(at(2026, 10, 27, 10, 15));
  });

  test("day of month and day of week both set: one of them matches", () => {
    // 13th of the month or a Friday. 2026-10-30 is a Friday, 2026-11-13 is the 13th.
    expect(next("0 0 13 * 5", at(2026, 10, 28))).toEqual(at(2026, 10, 30));
    expect(next("0 0 13 * 5", at(2026, 11, 7))).toEqual(at(2026, 11, 13));
  });

  test("a day field with a star: both must match", () => {
    expect(next("0 0 */2 * 1", at(2026, 10, 27))).toEqual(at(2026, 11, 9));
  });

  test("month change and leap day", () => {
    expect(next("0 0 1 * *", at(2026, 12, 15))).toEqual(at(2027, 1, 1));
    expect(next("0 0 29 2 *", at(2026, 3, 1))).toEqual(at(2028, 2, 29));
  });
});

describe("nextRun in the owner's time zone", () => {
  const NY = "America/New_York";
  const iso = (c: string, after: string, tz: string) => nextRun(parseCron(c), new Date(after), tz)?.toISOString();

  test("08:00 is 08:00 on the owner's clock, not the machine's", () => {
    expect(iso("0 8 * * *", "2026-10-27T13:00:00Z", NY)).toBe("2026-10-28T12:00:00.000Z");
    expect(iso("0 8 * * *", "2026-10-27T13:00:00Z", "Asia/Jakarta")).toBe("2026-10-28T01:00:00.000Z");
  });

  test("the day of week is the owner's day", () => {
    // 2026-10-26 00:00Z is Monday 07:00 in Jakarta and Sunday 20:00 in New York.
    expect(iso("0 8 * * 1", "2026-10-26T00:00:00Z", "Asia/Jakarta")).toBe("2026-10-26T01:00:00.000Z");
    expect(iso("0 8 * * 1", "2026-10-26T00:00:00Z", NY)).toBe("2026-10-26T12:00:00.000Z");
  });

  test("summer time ends: 08:00 stays 08:00", () => {
    expect(iso("0 8 * * *", "2026-10-31T13:00:00Z", NY)).toBe("2026-11-01T13:00:00.000Z");
  });

  test("a time that comes two times runs once", () => {
    expect(iso("30 1 * * *", "2026-11-01T04:00:00Z", NY)).toBe("2026-11-01T05:30:00.000Z");
    expect(iso("30 1 * * *", "2026-11-01T05:30:00Z", NY)).toBe("2026-11-02T06:30:00.000Z");
  });

  test("a time that the clock skips runs after the gap", () => {
    expect(iso("30 2 * * *", "2027-03-14T05:00:00Z", NY)).toBe("2027-03-14T07:30:00.000Z");
  });
});
