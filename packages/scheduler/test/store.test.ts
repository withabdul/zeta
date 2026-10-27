import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore, MAX_JOBS } from "../src";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

function setup(start = at(2026, 10, 27, 10)) {
  const clock = { now: start };
  const store = new JobStore(":memory:", () => clock.now);
  return { clock, store };
}

describe("JobStore", () => {
  test("a cron job gets its next run time", () => {
    const { store } = setup();
    const job = store.add({ kind: "cron", cron: "0 8 * * *", prompt: "send the agenda" });
    expect(job.nextRun).toBe(at(2026, 10, 28, 8).toISOString());
    expect(job.priority).toBe("normal");
    expect(store.get(job.id)).toEqual(job);
  });

  test("rejects a bad cron, a time in the past, and an empty prompt", () => {
    const { store } = setup();
    expect(() => store.add({ kind: "cron", cron: "0 8 *", prompt: "x" })).toThrow("needs 5 fields");
    expect(() => store.add({ kind: "once", at: at(2026, 10, 27, 9), prompt: "x" })).toThrow("in the past");
    expect(() => store.add({ kind: "once", at: new Date("nonsense"), prompt: "x" })).toThrow("not valid");
    expect(() => store.add({ kind: "once", at: at(2026, 10, 27, 11), prompt: "  " })).toThrow("empty");
  });

  test("a version 1 database gets jobs.origin; its jobs stay", () => {
    const path = join(mkdtempSync(join(tmpdir(), "zeta-jobs-")), "scheduler.db");
    const old = new Database(path, { create: true, strict: true });
    old.run(`CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, cron TEXT, next_run TEXT NOT NULL, prompt TEXT NOT NULL,
      priority TEXT NOT NULL, guarded INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_run TEXT, last_status TEXT)`);
    old.run("INSERT INTO jobs (id, kind, next_run, prompt, priority, created_at) VALUES ('a1', 'once', '2026-10-28T00:00:00.000Z', 'old', 'normal', '2026-10-27T00:00:00.000Z')");
    old.run("PRAGMA user_version = 1");
    old.close();

    const store = new JobStore(path, () => at(2026, 10, 27, 10));
    expect(store.get("a1")).toMatchObject({ prompt: "old", origin: undefined });
    const job = store.add({ kind: "once", at: at(2026, 10, 29), prompt: "new", origin: "telegram:100:t2" });
    expect(store.get(job.id)!.origin).toBe("telegram:100:t2");
    store.close();
  });

  test("the schedule has a limit", () => {
    const { store } = setup();
    for (let i = 0; i < MAX_JOBS; i++) store.add({ kind: "once", at: at(2026, 10, 28), prompt: `p${i}` });
    expect(() => store.add({ kind: "once", at: at(2026, 10, 28), prompt: "one more" })).toThrow("full");
  });

  test("list is ordered by the next run", () => {
    const { store } = setup();
    const late = store.add({ kind: "once", at: at(2026, 10, 29), prompt: "late" });
    const soon = store.add({ kind: "once", at: at(2026, 10, 27, 11), prompt: "soon" });
    expect(store.list().map((j) => j.id)).toEqual([soon.id, late.id]);
  });

  test("claim: a follow-up leaves, a cron job moves to its next time after now", () => {
    const { store } = setup();
    const once = store.add({ kind: "once", at: at(2026, 10, 27, 11), prompt: "check" });
    const cron = store.add({ kind: "cron", cron: "0 * * * *", prompt: "hourly" });
    // The daemon was off for 3 hours: the missed runs become one run.
    const now = at(2026, 10, 27, 14, 5);
    const due = store.due(now);
    expect(due.map((j) => j.id).sort()).toEqual([once.id, cron.id].sort());
    for (const j of due) store.claim(j, now);
    expect(store.get(once.id)).toBeUndefined();
    expect(store.get(cron.id)!.nextRun).toBe(at(2026, 10, 27, 15).toISOString());
    expect(store.due(now)).toEqual([]);
  });

  test("finish records the last run", () => {
    const { store } = setup();
    const job = store.add({ kind: "cron", cron: "0 8 * * *", prompt: "x" });
    store.finish(job.id, "done", at(2026, 10, 28, 8, 1));
    expect(store.get(job.id)).toMatchObject({ lastStatus: "done", lastRun: at(2026, 10, 28, 8, 1).toISOString() });
  });

  test("notices: queued ones wait, digested ones leave the queue", () => {
    const { store } = setup();
    const base = { type: "followup", priority: "low" as const, text: "t", reason: "r" };
    const a = store.addNotice({ ...base, at: at(2026, 10, 27, 9).toISOString(), status: "queued" });
    store.addNotice({ ...base, at: at(2026, 10, 27, 9, 30).toISOString(), status: "sent" });
    const b = store.addNotice({ ...base, at: at(2026, 10, 27, 9, 45).toISOString(), status: "queued" });
    expect(store.queued().map((n) => n.id)).toEqual([a.id, b.id]);
    store.markDigested([a.id]);
    expect(store.queued().map((n) => n.id)).toEqual([b.id]);
  });

  test("sends: count since a time; rows older than a day go", () => {
    const { store } = setup();
    store.recordSend(at(2026, 10, 25, 10));
    store.recordSend(at(2026, 10, 27, 9, 30));
    store.recordSend(at(2026, 10, 27, 9, 50));
    expect(store.sendsSince(at(2026, 10, 27, 9))).toBe(2);
    expect(store.sendsSince(at(2026, 10, 20))).toBe(2);
  });

  test("a new time zone moves cron jobs to the new clock; follow-ups keep their time", () => {
    const clock = { now: new Date("2026-10-27T03:00:00Z") };
    const store = new JobStore(":memory:", () => clock.now, "Asia/Jakarta");
    const cron = store.add({ kind: "cron", cron: "0 8 * * *", prompt: "agenda" });
    const once = store.add({ kind: "once", at: new Date("2026-10-28T00:00:00Z"), prompt: "x" });
    expect(cron.nextRun).toBe("2026-10-28T01:00:00.000Z");
    store.setTimeZone("America/New_York");
    expect(store.timeZone).toBe("America/New_York");
    expect(store.get(cron.id)!.nextRun).toBe("2026-10-27T12:00:00.000Z");
    expect(store.get(once.id)!.nextRun).toBe(once.nextRun);
  });

  test("state keeps values", () => {
    const { store } = setup();
    expect(store.getState("k")).toBeUndefined();
    store.setState("k", "1");
    store.setState("k", "2");
    expect(store.getState("k")).toBe("2");
  });
});
