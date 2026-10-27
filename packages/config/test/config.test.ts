import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_DEBOUNCE_MS, loadConfig, ownerTimeZone, readConfig, watchConfig } from "../src";

const dir = mkdtempSync(join(tmpdir(), "zeta-config-"));
const file = (name: string, text: string) => {
  const p = join(dir, name);
  writeFileSync(p, text);
  return p;
};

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
