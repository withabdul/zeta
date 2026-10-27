import { describe, expect, test } from "bun:test";
import { FakeCompleter, type TurnResult } from "@zeta/core";
import { InterruptPolicy, JobStore, Scheduler, type HeartbeatRecord, type ScheduledRun, type SchedulerOptions } from "../src";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const done = (text: string): TurnResult => ({ status: "done", text, steps: 1, costUsd: 0.01 });

function setup(o: Partial<SchedulerOptions> & { run?: (r: ScheduledRun, signal: AbortSignal) => Promise<TurnResult>; records?: HeartbeatRecord[][]; router?: unknown[] } = {}) {
  const clock = { now: at(2026, 10, 27, 10) };
  const store = new JobStore(":memory:", () => clock.now);
  const sent: string[] = [];
  const runs: ScheduledRun[] = [];
  const muted = new Set<string>();
  const completer = new FakeCompleter(o.router ?? []);
  const checks: Date[] = [];
  const batches = [...(o.records ?? [])];
  const scheduler = new Scheduler({
    store,
    policy: new InterruptPolicy({ maxPerHour: 4, digestMinutes: 60 }),
    notify: async (text) => void sent.push(text),
    runTurn: async (r, signal) => {
      runs.push(r);
      return o.run ? o.run(r, signal) : done(`result of ${r.key}`);
    },
    muted: () => muted,
    now: () => clock.now,
    heartbeat: o.records
      ? {
          sources: [{ name: "test", check: (since) => (checks.push(since), batches.shift() ?? []) }],
          completer,
          everyMinutes: 30,
        }
      : undefined,
    ...o,
  });
  const tick = async () => {
    await scheduler.tick();
    await scheduler.idle();
  };
  return { clock, store, sent, runs, muted, completer, checks, scheduler, tick };
}

describe("Scheduler jobs", () => {
  test("a due follow-up runs once in a background turn and the result goes to the owner", async () => {
    const { clock, store, sent, runs, tick } = setup();
    const job = store.add({ kind: "once", at: at(2026, 10, 27, 10, 30), prompt: "check the deploy" });
    await tick();
    expect(runs).toEqual([]);
    clock.now = at(2026, 10, 27, 10, 30);
    await tick();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ key: `job:${job.id}`, guarded: false, once: true });
    expect(runs[0]!.text).toContain("check the deploy");
    expect(store.get(job.id)).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith(`result of job:${job.id}`);
    expect(sent[0]).toContain(`Why: follow-up ${job.id}`);
    expect(sent[0]).not.toContain("/mute");
    await tick();
    expect(runs).toHaveLength(1);
  });

  test("a cron job runs, stays in the schedule and records its status", async () => {
    const { clock, store, sent, runs, tick } = setup();
    const job = store.add({ kind: "cron", cron: "0 11 * * *", prompt: "agenda" });
    clock.now = at(2026, 10, 27, 11);
    await tick();
    expect(runs[0]).toMatchObject({ key: `job:${job.id}`, once: false });
    expect(store.get(job.id)).toMatchObject({ nextRun: at(2026, 10, 28, 11).toISOString(), lastStatus: "done" });
    // Markdown: the "*" of the cron and the "_" of the type are escaped.
    expect(sent[0]).toContain(`Why: cron job ${job.id} "0 11 \\* \\* \\*". Not useful? Send /mute cron\\_${job.id}`);
  });

  test("a job's run and notice go to the chat or topic where it was made", async () => {
    const to: (string | undefined)[] = [];
    const { clock, store, runs, tick } = setup({ notify: async (_text, origin) => void to.push(origin) });
    store.add({ kind: "once", at: at(2026, 10, 27, 10, 1), prompt: "x", origin: "telegram:-100:t3:u1" });
    store.add({ kind: "once", at: at(2026, 10, 27, 10, 1), prompt: "y" });
    clock.now = at(2026, 10, 27, 10, 1);
    await tick();
    expect(runs.map((r) => r.origin).sort()).toEqual(["telegram:-100:t3:u1", undefined]);
    expect(to.sort()).toEqual(["telegram:-100:t3:u1", undefined]);
  });

  test("a job made in guarded mode runs in guarded mode", async () => {
    const { clock, store, runs, tick } = setup();
    store.add({ kind: "once", at: at(2026, 10, 27, 10, 1), prompt: "x", guarded: true });
    clock.now = at(2026, 10, 27, 10, 1);
    await tick();
    expect(runs[0]!.guarded).toBe(true);
  });

  test("a cron run that did not end is skipped, not run twice", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { clock, store, runs, scheduler } = setup({ run: async () => (await gate, done("ok")) });
    store.add({ kind: "cron", cron: "* * * * *", prompt: "x" });
    clock.now = at(2026, 10, 27, 10, 1);
    await scheduler.tick();
    clock.now = at(2026, 10, 27, 10, 2);
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    release();
    await scheduler.idle();
  });

  test("a failed low-priority run is sent now, not only in the digest", async () => {
    const { clock, store, sent, tick } = setup({ run: async () => ({ status: "error", text: "", steps: 0, costUsd: 0, reason: "boom" }) });
    store.add({ kind: "once", at: at(2026, 10, 27, 10, 1), prompt: "x", priority: "low" });
    clock.now = at(2026, 10, 27, 10, 1);
    await tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith("The task ended (error: boom).");
  });

  test("stop aborts the turns; a stopped turn sends no notice", async () => {
    const { clock, store, sent, scheduler } = setup({
      run: (_r, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ status: "stopped", text: "", steps: 0, costUsd: 0 }))),
    });
    store.add({ kind: "once", at: at(2026, 10, 27, 10, 1), prompt: "x" });
    clock.now = at(2026, 10, 27, 10, 1);
    await scheduler.tick();
    expect(scheduler.running()).toHaveLength(1);
    await scheduler.stop();
    expect(scheduler.running()).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("Scheduler notices", () => {
  const notice = { type: "followup", priority: "normal" as const, text: "hello", reason: "test" };

  test("quiet hours: the notice waits, and the digest goes in the morning", async () => {
    const { clock, store, sent, scheduler, tick } = setup();
    clock.now = at(2026, 10, 27, 23);
    await scheduler.notice(notice);
    await scheduler.notice({ ...notice, text: "second" });
    expect(sent).toEqual([]);
    clock.now = at(2026, 10, 28, 6, 59);
    await tick();
    expect(sent).toEqual([]);
    clock.now = at(2026, 10, 28, 7);
    await tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith("Digest: 2 notices");
    // Follow-ups only: no type and no mute line.
    expect(sent[0]).toContain("1\\. hello\nWhy: test.");
    expect(sent[0]).toContain("2\\. second");
    expect(sent[0]).not.toContain("followup");
    expect(sent[0]).not.toContain("/mute");
    expect(store.queued()).toEqual([]);
  });

  test("configure: a new policy applies to the next notice", async () => {
    const { sent, scheduler } = setup();
    scheduler.configure({ policy: new InterruptPolicy({ quietHours: { start: "09:00", end: "11:00" } }) });
    await scheduler.notice(notice);
    expect(sent).toEqual([]);
  });

  test("urgent goes also in quiet hours", async () => {
    const { clock, sent, scheduler } = setup();
    clock.now = at(2026, 10, 27, 23);
    await scheduler.notice({ ...notice, priority: "urgent" });
    expect(sent).toHaveLength(1);
  });

  test("rate limit: after 4 messages in an hour, notices wait for the digest", async () => {
    const { store, sent, scheduler } = setup();
    for (let i = 0; i < 6; i++) await scheduler.notice({ ...notice, text: `n${i}` });
    expect(sent).toHaveLength(4);
    expect(store.queued().map((n) => n.text)).toEqual(["n4", "n5"]);
  });

  test("a muted type does not go, also from the digest", async () => {
    const { clock, store, sent, muted, scheduler, tick } = setup();
    const deploy = { ...notice, type: "deploy" };
    await scheduler.notice({ ...deploy, priority: "low" });
    muted.add("deploy");
    await scheduler.notice(deploy);
    expect(sent).toEqual([]);
    clock.now = at(2026, 10, 27, 11);
    await tick();
    expect(sent).toEqual([]);
    expect(store.queued()).toEqual([]);
  });

  test("a follow-up is never muted, also with an old mute in memory", async () => {
    const { sent, muted, scheduler } = setup();
    muted.add("followup");
    await scheduler.notice(notice);
    expect(sent).toHaveLength(1);
  });

  test("a notice that cannot be sent waits for the digest", async () => {
    const { store, scheduler } = setup({ notify: async () => Promise.reject(new Error("offline")) });
    await scheduler.notice(notice);
    expect(store.queued()).toHaveLength(1);
  });
});

describe("Scheduler heartbeat", () => {
  const rec = (line: string, o: Partial<HeartbeatRecord> = {}): HeartbeatRecord => ({ source: "test", type: "memory_suggestion", line, ...o });

  test("no records: no model call", async () => {
    const { completer, checks, tick } = setup({ records: [] });
    await tick();
    expect(checks).toHaveLength(1);
    expect(completer.requests).toEqual([]);
  });

  test("one heartbeat per interval; since = the last heartbeat", async () => {
    const { clock, checks, tick } = setup({ records: [] });
    await tick();
    clock.now = at(2026, 10, 27, 10, 29);
    await tick();
    expect(checks).toHaveLength(1);
    clock.now = at(2026, 10, 27, 10, 30);
    await tick();
    expect(checks).toHaveLength(2);
    expect(checks[1]).toEqual(at(2026, 10, 27, 10));
  });

  test("the router routes: notify sends, log and ignore do not, act runs a turn", async () => {
    const { sent, runs, completer, tick } = setup({
      records: [[rec("note me"), rec("log me"), rec("skip me"), rec("do it", { type: "deploy", untrusted: true })]],
      router: [
        {
          items: [
            { index: 0, route: "notify", priority: "normal" },
            { index: 1, route: "log", priority: "low" },
            { index: 2, route: "ignore", priority: "low" },
            { index: 3, route: "act", priority: "normal" },
          ],
        },
      ],
    });
    await tick();
    expect(completer.requests).toHaveLength(1);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ key: "heartbeat", guarded: true, once: true });
    expect(runs[0]!.text).toContain("- [test/deploy] do it");
    expect(runs[0]!.text).not.toContain("note me");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toStartWith("note me\n\nWhy: heartbeat, source test, router chose notify. Not useful? Send /mute memory\\_suggestion");
    expect(sent[1]).toStartWith("result of heartbeat");
    expect(sent[1]).toContain("/mute deploy");
  });

  test("configure: heartbeat 0 stops it, a new value starts it again", async () => {
    const { clock, checks, scheduler, tick } = setup({ records: [] });
    scheduler.configure({ heartbeat: { everyMinutes: 0 } });
    await tick();
    expect(checks).toHaveLength(0);
    scheduler.configure({ heartbeat: { everyMinutes: 10 } });
    clock.now = at(2026, 10, 27, 10, 1);
    await tick();
    expect(checks).toHaveLength(1);
  });

  test("a router error sends the records to the digest", async () => {
    const { store, sent, tick } = setup({ records: [[rec("a")]], router: [new Error("no quota")] });
    await tick();
    expect(sent).toEqual([]);
    expect(store.queued().map((n) => n.text)).toEqual(["a"]);
  });
});
