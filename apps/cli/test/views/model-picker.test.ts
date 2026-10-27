import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, loadKeys, saveConfig, saveKey } from "@zeta/config";
import { formOpen, initialPicker, pickerLines, reducePicker, tokens, usd, wrap, type PickerEvent, type PickerState } from "../../src/views/model-picker";
import { CATALOG_TTL_MS, loadCatalog, trimCatalog, type Catalog } from "../../src/providers/models-dev";
import { anthropicProvider, closestEffort, signedIn, type ProviderModel } from "../../src/providers/providers";

const dir = mkdtempSync(join(tmpdir(), "zeta-picker-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const strip = (t: string) => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const rows = [
  { id: "anthropic", name: "Anthropic", keyEnv: "ANTHROPIC_API_KEY", keyUrl: "example.test/keys" },
  { id: "other", name: "Other", keyEnv: "OTHER_KEY", keyUrl: "other.test/keys" },
];
const models: ProviderModel[] = [
  { value: "default", label: "Default", id: "default" },
  { value: "sonnet", label: "Sonnet", id: "claude-sonnet-x", description: "Fast and smart.", effort: ["low", "high", "max"], thinking: true, fast: true },
  { value: "opus", label: "Opus", id: "claude-opus-x" },
];
const catalog: Catalog = {
  anthropic: {
    name: "Anthropic",
    models: { "claude-sonnet-x": { name: "Sonnet", context: 1_000_000, output: 128_000, cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } } },
  },
};

function run(s: PickerState, ...events: PickerEvent[]) {
  let effect;
  for (const e of events) ({ state: s, effect } = reducePicker(s, e));
  return { state: s, effect };
}
const key = (name: string, extra: object = {}): PickerEvent => ({ type: "key", key: { name, ...extra } });
const typed = (text: string): PickerEvent[] => [...text].map((ch) => ({ type: "key", str: ch, key: { sequence: ch } }));
const ready: PickerEvent = { type: "loaded", provider: "anthropic", load: { kind: "ready", auth: "login", models } };

describe("model picker state", () => {
  test("opens on the current provider and, after load, on the current model", () => {
    const s0 = initialPicker(rows, { provider: "anthropic", model: "claude-opus-x" });
    expect(s0.loads.anthropic).toEqual({ kind: "loading" });
    expect(run(s0, ready).state.m).toBe(2);
    expect(run(initialPicker(rows, { provider: "anthropic" }), ready).state.m).toBe(0);
  });

  test("enter picks the model; a number picks that row; esc cancels", () => {
    const s = run(initialPicker(rows, { provider: "anthropic" }), ready).state;
    expect(run(s, key("down"), key("return")).effect).toEqual({ kind: "pick", choice: { role: "default", provider: "anthropic", model: "sonnet" } });
    expect(run(s, { type: "key", key: { sequence: "3" } }).effect).toEqual({ kind: "pick", choice: { role: "default", provider: "anthropic", model: "opus" } });
    expect(run(s, key("escape")).effect).toEqual({ kind: "cancel" });
  });

  test("moving to a provider loads it once", () => {
    const s = run(initialPicker(rows, { provider: "anthropic" }), ready, key("left")).state;
    const r = run(s, key("down"));
    expect(r.effect).toEqual({ kind: "load", provider: "other" });
    expect(run(r.state, key("up")).effect).toBeUndefined();
  });

  test("no key: the form takes the key, checks it, then loads again", () => {
    let s = run(initialPicker(rows, { provider: "anthropic" }), { type: "loaded", provider: "anthropic", load: { kind: "no-key" } }).state;
    expect(formOpen(s)).toBe(true);
    s = run(s, ...typed("sk-1q")).state; // "q" is text here, not cancel.
    expect(s.keyText).toBe("sk-1q");
    const r = run(s, key("return"));
    expect(r.effect).toEqual({ kind: "checkKey", provider: "anthropic", key: "sk-1q" });
    expect(run(r.state, ...typed("x")).state.keyText).toBe("sk-1q"); // no edits while checking

    const bad = run(r.state, { type: "keyChecked", provider: "anthropic", error: "key rejected (401)" }).state;
    expect(bad.keyStatus).toEqual({ kind: "error", text: "key rejected (401)" });
    const good = run(r.state, { type: "keyChecked", provider: "anthropic" });
    expect(good.effect).toEqual({ kind: "load", provider: "anthropic" });
    expect(good.state.keyText).toBe("");
  });

  test("k opens the form on a ready provider; esc closes only the form", () => {
    const s = run(initialPicker(rows, { provider: "anthropic" }), ready, key("k")).state;
    expect(formOpen(s)).toBe(true);
    const back = run(s, key("escape"));
    expect(back.effect).toBeUndefined();
    expect(formOpen(back.state)).toBe(false);
  });
});

describe("effort", () => {
  test("closest supported level, the lower one on a tie", () => {
    expect(closestEffort("high", ["low", "high"])).toBe("high");
    expect(closestEffort("xhigh", ["low", "medium", "high", "max"])).toBe("high");
    expect(closestEffort("max", ["low", "medium"])).toBe("medium");
    expect(closestEffort("low", [])).toBeUndefined();
  });

  test("left/right step through default and the model's levels; enter picks with the effort", () => {
    let s = run(initialPicker(rows, { provider: "anthropic", model: "sonnet" }), ready).state;
    expect(run(s, key("return")).effect).toEqual({ kind: "pick", choice: { role: "default", provider: "anthropic", model: "sonnet", effort: undefined } });
    s = run(s, key("right"), key("right")).state;
    expect(run(s, key("return")).effect).toEqual({ kind: "pick", choice: { role: "default", provider: "anthropic", model: "sonnet", effort: "high" } });
    s = run(s, key("right"), key("right"), key("right")).state; // stops at max
    expect(s.efforts["anthropic/sonnet"]).toBe("max");
    expect(s.focus).toBe("model");
  });

  test("a saved level the model lacks shows as the closest one", () => {
    const s = run(initialPicker(rows, { provider: "anthropic", model: "sonnet" }, { "anthropic/sonnet": "xhigh" }), ready).state;
    expect(run(s, key("return")).effect).toMatchObject({ choice: { effort: "high" } });
  });

  test("a model without levels: left goes back; tab switches panels", () => {
    const s = run(initialPicker(rows, { provider: "anthropic", model: "opus" }), ready).state;
    expect(run(s, key("left")).state.focus).toBe("provider");
    expect(run(s, key("right")).state).toEqual(s);
    expect(run(s, key("tab")).state.focus).toBe("provider");
    expect(run(s, key("tab"), key("tab")).state.focus).toBe("model");
  });
});

describe("model picker roles", () => {
  const roles = { smol: { provider: "anthropic", model: "sonnet" } };

  test("r moves through the roles; the cursor and mark follow the role's model", () => {
    const s = run(initialPicker(rows, { provider: "anthropic", model: "opus" }, {}, roles), ready).state;
    expect(s.role).toBe("default");
    expect(s.m).toBe(2);
    const smol = run(s, key("r")).state;
    expect(smol.role).toBe("smol");
    expect(smol.m).toBe(1);
    expect(run(smol, key("return")).effect).toMatchObject({ choice: { role: "smol", model: "sonnet" } });
    expect(run(smol, key("r")).state.role).toBe("default");
  });

  test("an unset role: no mark, Enter sets it", () => {
    const smol = run(initialPicker(rows, { provider: "anthropic", model: "opus" }), ready, key("r")).state;
    expect(smol.role).toBe("smol");
    expect(smol.current.unset).toBe(true);
    expect(pickerLines(smol, 120, 30).map(strip).join("\n")).not.toContain("✓");
    expect(smol.m).toBe(0);
    expect(run(smol, key("down"), key("return")).effect).toMatchObject({ choice: { role: "smol", model: "sonnet" } });
  });

  test("the role bar shows the role, what it is for, and its model", () => {
    const s = run(initialPicker(rows, { provider: "anthropic", model: "opus" }, {}, roles, "smol"), ready).state;
    const wide = pickerLines(s, 120, 30).map(strip).join("\n");
    expect(wide).toContain("Role  default  smol ");
    expect(wide).not.toContain("vision");
    expect(wide).toContain("small background work: memory writer · now: anthropic / sonnet");
    expect(pickerLines(s, 70, 20).map(strip)[0]).toContain("smol · Anthropic › Sonnet");
  });
});

describe("model picker render", () => {
  const s = run(initialPicker(rows, { provider: "anthropic", model: "sonnet" }), ready, { type: "catalog", catalog }).state;

  test("wide: three panels, info shows context and pricing", () => {
    const lines = pickerLines(s, 120, 30).map(strip);
    expect(lines).toHaveLength(30);
    expect(lines.every((l) => l.length === 119)).toBe(true);
    const text = lines.join("\n");
    for (const part of ["PROVIDER", "MODEL", "INFO", "Anthropic ●", "▸ Sonnet ✓", "claude-sonnet-x", "1M tokens", "128K tokens", "$2.00", "$0.10", "◂ default  low  high  max ▸"]) {
      expect(text).toContain(part);
    }
  });

  test("wide: the key form masks the key", () => {
    const f = run(s, key("k"), ...typed("zzkey")).state;
    const text = pickerLines(f, 120, 30).map(strip).join("\n");
    expect(text).toContain("•••••▏");
    expect(text).not.toContain("zzkey");
    expect(text).toContain("~/.zeta/secrets/keys.json");
  });

  test("narrow: one panel and a summary line", () => {
    const lines = pickerLines(s, 70, 20).map(strip);
    expect(lines).toHaveLength(20);
    expect(lines[0]).toContain("Anthropic › Sonnet");
    expect(lines.join("\n")).toContain("1M ctx · in $2.00 · out $10.00");
  });

  test("helpers", () => {
    expect(tokens(1_000_000)).toBe("1M");
    expect(tokens(128_000)).toBe("128K");
    expect(usd(0.1)).toBe("$0.10");
    expect(usd(0.125)).toBe("$0.125");
    expect(wrap("one two three", 7)).toEqual(["one two", "three"]);
  });
});

describe("models.dev catalog", () => {
  const raw = {
    anthropic: {
      name: "Anthropic",
      models: {
        h: { name: "H", limit: { context: 10, output: 5 }, cost: { input: 1, output: 2, cache_read: 0.1, tiers: [{ input: 3, output: 4, tier: { type: "context", size: 100 } }] } },
      },
    },
    broken: "x",
  };
  const ok = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
  const fail = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  test("trim keeps the fields the picker shows", () => {
    expect(trimCatalog(raw)).toEqual({
      anthropic: {
        name: "Anthropic",
        models: { h: { name: "H", context: 10, output: 5, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: undefined }, tiers: [{ input: 3, output: 4, cacheRead: undefined, cacheWrite: undefined, above: 100 }] } },
      },
    });
  });

  test("cache: fresh is used, old is fetched again, a failed fetch uses the old cache", async () => {
    const path = join(dir, "cache", "models-dev.json");
    expect(await loadCatalog({ path, fetchFn: fail })).toEqual({});
    const first = await loadCatalog({ path, now: 1000, fetchFn: ok(raw) });
    expect(first.anthropic?.models.h?.context).toBe(10);
    expect(await loadCatalog({ path, now: 1000 + CATALOG_TTL_MS - 1, fetchFn: ok({}) })).toEqual(first);
    expect(await loadCatalog({ path, now: 1000 + CATALOG_TTL_MS, fetchFn: fail })).toEqual(first);
    expect(await loadCatalog({ path, now: 1000 + CATALOG_TTL_MS, fetchFn: ok({}) })).toEqual({});
  });
});

describe("keys, config, provider", () => {
  test("keys: save, replace, remove", () => {
    const path = join(dir, "secrets", "keys.json");
    expect(loadKeys(path)).toEqual({});
    saveKey("anthropic", "k1", path);
    saveKey("other", "k2", path);
    saveKey("anthropic", undefined, path);
    expect(loadKeys(path)).toEqual({ other: "k2" });
  });

  test("config merges and drops an unset model", () => {
    const path = join(dir, "config.json");
    saveConfig({ provider: "anthropic", model: "opus" }, path);
    writeFileSync(path, JSON.stringify({ ...loadConfig(path), other: 1 }));
    saveConfig({ model: undefined }, path);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ provider: "anthropic", other: 1 });
  });

  test("signed in: a login, a key, or a third-party backend", () => {
    expect(signedIn({})).toBe(false);
    expect(signedIn({ apiKeySource: "none" })).toBe(false);
    expect(signedIn({ email: "a@b.c" })).toBe(true);
    expect(signedIn({ apiProvider: "bedrock" })).toBe(true);
  });

  test("anthropic key check sends the key to the models endpoint", async () => {
    const seen: Request[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push(new Request(url, init));
      return new Response("{}", { status: init.headers && (init.headers as Record<string, string>)["x-api-key"] === "good" ? 200 : 401 });
    }) as unknown as typeof fetch;
    const p = anthropicProvider({} as never, () => dir, { fetchFn });
    expect(await p.checkKey("good")).toBeUndefined();
    expect(await p.checkKey("bad")).toBe("key rejected (401)");
    expect(seen[0]!.url).toBe("https://api.anthropic.com/v1/models?limit=1");
    expect(seen[0]!.headers.get("anthropic-version")).toBe("2023-06-01");
  });
});

describe("theme and welcome", () => {
  test("no color: plain text; color: 24-bit codes", async () => {
    const { paint, setColor, colorOn } = await import("../../src/ui/theme");
    const was = colorOn();
    setColor(false);
    expect(paint("x", "accent")).toBe("x");
    setColor(true);
    expect(paint("x", "accent")).toBe("\x1b[38;2;167;139;250mx\x1b[0m");
    expect(paint("x", "bar")).toContain("48;2;");
    setColor(was);
  });

  test("welcome shows the setup in a box and cuts a long cwd in the middle", async () => {
    const { welcomeLines, middle } = await import("../../src/ui/welcome");
    expect(middle("abcdefghij", 5)).toBe("ab…ij");
    const lines = welcomeLines({ version: "1.2.3", provider: "anthropic", model: "sonnet", mode: "chat", cwd: "C:\\" + "x".repeat(200), columns: 60 }).map(strip);
    const text = lines.join("\n");
    expect(text).toContain("v1.2.3");
    expect(text).toContain("anthropic / sonnet");
    expect(text).toContain("…");
    expect(lines.filter((l) => l.startsWith("│")).every((l) => l.length === lines.find((x) => x.startsWith("╭"))!.length)).toBe(true);
    expect(lines.every((l) => l.length < 60)).toBe(true);
  });
});
