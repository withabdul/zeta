import { describe, expect, test } from "bun:test";
import type { ToolContext, ToolSpec } from "@zeta/core";
import { JobStore, schedulerTools } from "../src";

const now = () => new Date(2026, 9, 27, 10);
const ctx = (guarded = false): ToolContext => ({ cwd: "/work", mode: "assistant", prefs: new Map(), guarded });

function setup() {
  const store = new JobStore(":memory:", now);
  const tools = new Map(schedulerTools(store, now).map((t) => [t.name, t] as [string, ToolSpec]));
  const run = (name: string, args: unknown, guarded = false) => tools.get(name)!.run(args, ctx(guarded));
  return { store, run };
}

describe("schedule_task", () => {
  test("needs exactly one of in_minutes, at, cron", async () => {
    const { run } = setup();
    expect(await run("schedule_task", { prompt: "x" })).toMatchObject({ isError: true });
    expect(await run("schedule_task", { prompt: "x", in_minutes: 5, cron: "* * * * *" })).toMatchObject({ isError: true });
  });

  test("in_minutes makes a follow-up", async () => {
    const { store, run } = setup();
    const r = await run("schedule_task", { prompt: "check the deploy", in_minutes: 30 });
    expect(r.isError).toBeUndefined();
    expect(r.text).toStartWith("scheduled: ");
    expect(store.list()[0]).toMatchObject({ kind: "once", nextRun: new Date(2026, 9, 27, 10, 30).toISOString(), guarded: false });
  });

  test("the job keeps the origin of the session", async () => {
    const { store } = setup();
    const tool = schedulerTools(store, now).find((t) => t.name === "schedule_task")!;
    await tool.run({ prompt: "x", in_minutes: 5 }, { ...ctx(), origin: "telegram:100:t4" });
    expect(store.list()[0]!.origin).toBe("telegram:100:t4");
  });

  test("at uses local time", async () => {
    const { store, run } = setup();
    await run("schedule_task", { prompt: "x", at: "2026-10-28T08:00" });
    expect(store.list()[0]!.nextRun).toBe(new Date(2026, 9, 28, 8).toISOString());
  });

  test("cron makes a repeating job; errors go back to the model", async () => {
    const { store, run } = setup();
    await run("schedule_task", { prompt: "agenda", cron: "0 8 * * 1-5", priority: "low" });
    expect(store.list()[0]).toMatchObject({ kind: "cron", cron: "0 8 * * 1-5", priority: "low" });
    expect(await run("schedule_task", { prompt: "x", cron: "0 8" })).toMatchObject({ isError: true });
    expect(await run("schedule_task", { prompt: "x", at: "2026-10-01T08:00" })).toMatchObject({ isError: true });
  });

  test("in guarded mode, the job is guarded", async () => {
    const { store, run } = setup();
    await run("schedule_task", { prompt: "x", in_minutes: 5 }, true);
    expect(store.list()[0]!.guarded).toBe(true);
  });
});

test("list_scheduled and cancel_scheduled", async () => {
  const { store, run } = setup();
  expect((await run("list_scheduled", {})).text).toBe("No scheduled tasks");
  const job = store.add({ kind: "cron", cron: "0 8 * * *", prompt: "agenda" });
  expect((await run("list_scheduled", {})).text).toBe(`${job.id} · cron "0 8 * * *", next 2026-10-28 08:00 · normal · agenda`);
  expect(await run("cancel_scheduled", { id: job.id })).toEqual({ text: `cancelled: ${job.id}` });
  expect(await run("cancel_scheduled", { id: job.id })).toMatchObject({ isError: true });
});

test("times use the store's time zone", async () => {
  const store = new JobStore(":memory:", () => new Date("2026-10-27T03:00:00Z"), "America/New_York");
  const schedule = schedulerTools(store).find((t) => t.name === "schedule_task")!;
  const r = await schedule.run({ prompt: "x", at: "2026-10-28T08:00" }, ctx());
  expect(store.list()[0]!.nextRun).toBe("2026-10-28T12:00:00.000Z");
  expect(r.text).toContain("once at 2026-10-28 08:00");
  expect(await schedule.run({ prompt: "x", at: "next week" }, ctx())).toMatchObject({ isError: true });
});
