import { describe, expect, test } from "bun:test";
import { catalogId, compactRole, contextWindow, DEFAULT_CONTEXT_WINDOW, sessionLimits, type Catalog } from "../src";

const catalog: Catalog = {
  "alibaba-token-plan": { name: "Token Plan", models: { "qwen3.8-max": { name: "Qwen3.8 Max", context: 1_000_000 }, "MiniMax-M2.5": { name: "MiniMax", context: 196_608 } } },
  anthropic: { name: "Anthropic", models: { "claude-x": { name: "X", context: 200_000 } } },
};

describe("context window", () => {
  test("config value, then models.dev, then the default", () => {
    expect(catalogId("alibaba")).toBe("alibaba-token-plan");
    expect(catalogId("anthropic")).toBe("anthropic");
    expect(contextWindow({ catalog, provider: "alibaba", model: "qwen3.8-max" })).toBe(1_000_000);
    expect(contextWindow({ catalog, provider: "anthropic", model: "claude-x" })).toBe(200_000);
    expect(contextWindow({ catalog, overrides: { "alibaba/qwen3.8-max": 300_000 }, provider: "alibaba", model: "qwen3.8-max" })).toBe(300_000);
    expect(contextWindow({ catalog, provider: "alibaba", model: "new-model" })).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(contextWindow({ catalog: {}, overrides: { "alibaba/x": 0 }, provider: "alibaba", model: "x" })).toBe(DEFAULT_CONTEXT_WINDOW);
  });

  test("the smol model compacts unless its window is smaller than the default model's", () => {
    const window = (p: string, m: string | undefined) => contextWindow({ catalog, provider: p, model: m ?? "qwen3.8-max" });
    const main = { provider: "alibaba", model: "qwen3.8-max" };
    expect(compactRole(main, { provider: "alibaba", model: "qwen3.8-max" }, window)).toEqual({ role: main, fallback: false });
    expect(compactRole(main, { provider: "alibaba", model: "MiniMax-M2.5" }, window)).toEqual({ role: main, fallback: true });
    const smol = { provider: "alibaba", model: "qwen3.8-max" };
    expect(compactRole({ provider: "anthropic", model: "claude-x" }, smol, window)).toEqual({ role: smol, fallback: false });
  });
});

describe("session limits", () => {
  test("defaults, owner values, and values out of range use the defaults", () => {
    expect(sessionLimits({})).toEqual({ compactPercent: 70, idleHours: 6 });
    expect(sessionLimits({ session: { compactPercent: 40, idleHours: 0 } })).toEqual({ compactPercent: 40, idleHours: 0 });
    expect(sessionLimits({ session: { compactPercent: 99, idleHours: -1 } })).toEqual({ compactPercent: 70, idleHours: 6 });
  });
});
