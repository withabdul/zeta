import { describe, expect, test } from "bun:test";
import { CONFIG_PATH } from "@zeta/config";
import { PolicyEngine, type ToolContext, type ToolSpec } from "@zeta/core";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsTools } from "../src";

const ctx: ToolContext = { cwd: "/work", mode: "assistant", prefs: new Map(), guarded: false };
const now = () => new Date("2026-10-27T07:06:00Z");

function setup(initial: object = { telegram: { owner: 1 } }) {
  const path = join(mkdtempSync(join(tmpdir(), "zeta-settings-")), "config.json");
  writeFileSync(path, JSON.stringify(initial));
  const tools = new Map(settingsTools(path, now).map((t) => [t.name, t] as [string, ToolSpec]));
  const run = (name: string, args: unknown) => tools.get(name)!.run(args, ctx);
  const file = () => JSON.parse(readFileSync(path, "utf8"));
  return { run, file };
}

describe("settings tools", () => {
  test("settings_get shows the time zone and the owner's time", async () => {
    const { run } = setup({ timezone: "America/New_York" });
    expect((await run("settings_get", {})).text).toBe(
      "timezone: America/New_York\nowner's time now: 2026-10-27 Tue 03:06 -04:00\nmemoryAuto: off\ncompactPercent: 70\nidleHours: 6",
    );
  });

  test("settings_set changes the compaction limits and keeps the other session values", async () => {
    const { run, file } = setup({ session: { compactPercent: 50, idleHours: 2 } });
    await run("settings_set", { compactPercent: 40 });
    expect(file()).toEqual({ session: { compactPercent: 40, idleHours: 2 } });
    const r = await run("settings_set", { idleHours: 0 });
    expect(file()).toEqual({ session: { compactPercent: 40, idleHours: 0 } });
    expect(r.text).toContain("idleHours: 0 (never)");
  });

  test("settings_set saves a time zone and keeps the other keys", async () => {
    const { run, file } = setup();
    const r = await run("settings_set", { timezone: "America/New_York" });
    expect(r.isError).toBeUndefined();
    expect(r.text).toContain("owner's time now: 2026-10-27 Tue 03:06 -04:00");
    expect(file()).toEqual({ telegram: { owner: 1 }, timezone: "America/New_York" });
  });

  test("a name that is not known changes nothing", async () => {
    const { run, file } = setup();
    expect(await run("settings_set", { timezone: "Manhattan" })).toMatchObject({ isError: true });
    expect(file()).toEqual({ telegram: { owner: 1 } });
  });

  test('"system" removes the time zone; memoryAuto; no value is an error', async () => {
    const { run, file } = setup({ timezone: "Asia/Jakarta" });
    await run("settings_set", { timezone: "system", memoryAuto: true });
    expect(file()).toEqual({ memoryAuto: true });
    expect(await run("settings_set", {})).toMatchObject({ isError: true });
  });

  test("settings_set needs the owner's approval, also with an allow rule; settings_get does not", () => {
    const [get, set] = settingsTools();
    const policy = new PolicyEngine([{ tool: "*", decision: "allow" }]);
    const pctx = { mode: "assistant" as const, guarded: false, cwd: "/work" };
    expect(policy.check(set!, { timezone: "UTC" }, pctx)).toEqual({ kind: "ask", reason: `Zeta settings file: ${CONFIG_PATH}` });
    expect(policy.check(get!, {}, pctx).kind).toBe("allow");
  });

  test("allowed senders cannot change settings: no tool in chat mode", () => {
    const [get, set] = settingsTools();
    expect(get!.modes).not.toContain("chat");
    expect(set!.modes).not.toContain("chat");
    expect(set!.modes).not.toContain("background");
  });
});
