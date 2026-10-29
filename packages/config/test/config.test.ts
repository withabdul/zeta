import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanMedia, CONFIG_DEBOUNCE_MS, loadConfig, mediaDayDir, ownerTimeZone, readConfig, savedRole, turnMaxSteps, watchConfig } from "../src";

const dir = mkdtempSync(join(tmpdir(), "zeta-config-"));
const file = (name: string, text: string) => {
  const p = join(dir, name);
  writeFileSync(p, text);
  return p;
};

describe("media folders", () => {
  test("cleanMedia removes day folders older than the limit, nothing else", () => {
    const media = join(dir, "media");
    for (const name of ["2026-10-10", "2026-10-20", "2026-10-27", "notes"]) mkdirSync(join(media, name), { recursive: true });
    const now = new Date("2026-10-27T12:00:00Z");
    expect(cleanMedia(media, 7, now)).toEqual(["2026-10-10"]);
    expect(existsSync(join(media, "2026-10-10"))).toBe(false);
    expect(existsSync(join(media, "2026-10-20"))).toBe(true);
    expect(existsSync(join(media, "notes"))).toBe(true);
    expect(mediaDayDir(media, now)).toBe(join(media, "2026-10-27"));
  });

  test("cleanMedia with no folder does nothing", () => {
    expect(cleanMedia(join(dir, "none"))).toEqual([]);
  });
});

describe("savedRole", () => {
  test("an old vision role in the file has no effect", () => {
    const config = { provider: "anthropic", model: "opus", roles: { smol: { provider: "anthropic", model: "haiku" }, vision: { provider: "x", model: "y" } } } as never;
    expect(savedRole(config, "default").model).toBe("opus");
    expect(savedRole(config, "smol").model).toBe("haiku");
  });
});

describe("turnMaxSteps", () => {
  test("100 by default; a whole number of 1 or more from limits.maxSteps; other values use the default", () => {
    expect(turnMaxSteps({})).toBe(100);
    expect(turnMaxSteps({ limits: { maxSteps: 250 } })).toBe(250);
    expect(turnMaxSteps({ limits: { maxSteps: 1 } })).toBe(1);
    for (const bad of [0, -5, 2.5, "50" as unknown as number]) expect(turnMaxSteps({ limits: { maxSteps: bad } })).toBe(100);
  });
});

describe("readConfig", () => {
  test("a missing file is {}", () => {
    expect(readConfig(join(dir, "none.json"))).toEqual({});
  });

  test("a file that is not a JSON object is an error; loadConfig gives {}", () => {
    const bad = file("bad.json", '{ "timezone": ');
    expect(() => readConfig(bad)).toThrow("is not valid JSON");
    expect(loadConfig(bad)).toEqual({});
    expect(() => readConfig(file("array.json", "[]"))).toThrow("must contain a JSON object");
  });

  test("reads the settings", () => {
    expect(readConfig(file("ok.json", '{ "timezone": "Asia/Jakarta" }'))).toEqual({ timezone: "Asia/Jakarta" });
  });
});

test("watchConfig: a change calls onChange; a bad file calls onError one time", async () => {
  const sub = mkdtempSync(join(tmpdir(), "zeta-watch-"));
  const path = join(sub, "config.json");
  writeFileSync(path, "{}");
  const changes: unknown[] = [];
  const errors: string[] = [];
  const w = watchConfig({ path, onChange: (c) => changes.push(c), onError: (e) => errors.push(e) });
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 40 && !ok(); i++) await Bun.sleep(50);
  };
  try {
    writeFileSync(path, '{ "timezone": "America/New_York" }');
    await until(() => changes.length > 0);
    expect(changes.at(-1)).toEqual({ timezone: "America/New_York" });
    writeFileSync(path, "{ bad");
    await until(() => errors.length > 0);
    writeFileSync(path, "{ bad");
    await Bun.sleep(CONFIG_DEBOUNCE_MS + 200);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("is not valid JSON");
  } finally {
    w.close();
  }
});

test("ownerTimeZone checks the name", () => {
  expect(ownerTimeZone({})).toBeUndefined();
  expect(ownerTimeZone({ timezone: "America/New_York" })).toBe("America/New_York");
  expect(() => ownerTimeZone({ timezone: "EST5" })).toThrow("is not known");
});
