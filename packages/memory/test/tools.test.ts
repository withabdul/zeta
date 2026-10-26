import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PolicyEngine, type ToolContext, type ToolSpec } from "@zeta/core";
import { MEMORY_MAX_CHARS, memoryBlock, preferenceMap } from "../src/context";
import { MemoryStore } from "../src/store";
import { memoryTools } from "../src/tools";

let store: MemoryStore;
let tools: Map<string, ToolSpec>;
const ctx = (guarded = false): ToolContext => ({ cwd: ".", mode: "assistant", prefs: new Map(), guarded });
const run = (name: string, args: unknown, guarded = false) => tools.get(name)!.run(args, ctx(guarded));

beforeEach(() => {
  store = new MemoryStore(":memory:");
  tools = new Map(memoryTools(store).map((t) => [t.name, t]));
});
afterEach(() => store.close());

describe("memory_write", () => {
  test("adds a fact as the owner's word", async () => {
    expect((await run("memory_write", { subject: "pref.reply_length", value: "short" })).isError).toBeUndefined();
    expect(store.get("pref.reply_length")?.source).toBe("owner_said");
  });

  test("in a guarded session the fact is inferred", async () => {
    await run("memory_write", { subject: "note.car", value: "red" }, true);
    expect(store.get("note.car")).toMatchObject({ source: "inferred", confidence: 0.4 });
  });

  test("does not change a fact that exists", async () => {
    store.write({ subject: "profile.timezone", value: "Asia/Jakarta", source: "owner_said" });
    const out = await run("memory_write", { subject: "profile.timezone", value: "Asia/Tokyo" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("memory_replace");
    expect(store.get("profile.timezone")?.value).toBe("Asia/Jakarta");
  });

  test("a bad subject is an error the model can fix", async () => {
    const out = await run("memory_write", { subject: "Timezone", value: "x" });
    expect(out).toMatchObject({ isError: true });
    expect(out.text).toContain("invalid subject");
  });
});

describe("memory_replace and memory_invalidate", () => {
  test("replace changes the value and keeps the history", async () => {
    store.write({ subject: "profile.timezone", value: "Asia/Jakarta", source: "owner_said" });
    expect((await run("memory_replace", { subject: "profile.timezone", value: "Asia/Tokyo" })).text).toStartWith("replaced");
    expect(store.history("profile.timezone").map((f) => f.value)).toEqual(["Asia/Jakarta", "Asia/Tokyo"]);
    expect((await run("memory_replace", { subject: "profile.city", value: "x" })).isError).toBe(true);
  });

  test("invalidate forgets the fact", async () => {
    store.write({ subject: "note.car", value: "red", source: "owner_said" });
    expect((await run("memory_invalidate", { subject: "note.car" })).text).toBe("forgot: note.car");
    expect((await run("memory_invalidate", { subject: "note.car" })).isError).toBe(true);
  });

  test("the policy asks the owner for replace and invalidate, not for write and search", () => {
    const policy = new PolicyEngine();
    const p = { mode: "assistant" as const, guarded: false, cwd: "." };
    expect(policy.check(tools.get("memory_replace")!, {}, p).kind).toBe("ask");
    expect(policy.check(tools.get("memory_invalidate")!, {}, p).kind).toBe("ask");
    expect(policy.check(tools.get("memory_write")!, {}, p).kind).toBe("allow");
    expect(policy.check(tools.get("memory_search")!, {}, p).kind).toBe("allow");
  });
});

test("memory_search shows facts and episodes", async () => {
  store.write({ subject: "note.trip", value: "Trip to Bali", source: "owner_said" });
  store.addEpisode({ summary: "Booked the Bali hotel" });
  const out = await run("memory_search", { query: "bali" });
  expect(out.text).toContain("note.trip = Trip to Bali (owner_said");
  expect(out.text).toContain("episode");
  expect((await run("memory_search", { query: "nothing" })).text).toBe("No memory found");
});

describe("memory block", () => {
  test("profile and preferences, no notes without a match", () => {
    expect(memoryBlock(store)).toBeUndefined();
    store.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
    store.write({ subject: "pref.reply_language", value: "id", source: "owner_said" });
    store.write({ subject: "note.car", value: "red", source: "owner_said" });
    expect(memoryBlock(store, "hello")).toEqual({ label: "memory", text: "profile.name: Abdul\npref.reply_language: id" });
    expect(preferenceMap(store)).toEqual(new Map([["pref.reply_language", "id"]]));
    store.write({ subject: "pref.reply_length", value: "short", source: "inferred" });
    expect(memoryBlock(store)!.text).toContain("pref.reply_length: short (inferred)");
    // Inferred preferences do not bind tool arguments.
    expect(preferenceMap(store).has("pref.reply_length")).toBe(false);
  });

  test("targeted: facts and episodes that match words of the owner's message", () => {
    store.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
    store.write({ subject: "note.car", value: "red Honda", source: "owner_said" });
    store.write({ subject: "note.trip", value: "Bali in December", source: "owner_said" });
    store.addEpisode({ summary: "Booked the car service for the Honda", at: "2026-10-20T00:00:00.000Z" });
    const text = memoryBlock(store, "When is the Honda service? My car is loud.")!.text;
    expect(text).toBe("profile.name: Abdul\nrelated:\nnote.car: red Honda\npast episodes:\n2026-10-20: Booked the car service for the Honda");
    // Common and short words do not match everything.
    expect(memoryBlock(store, "is it a the and")!.text).toBe("profile.name: Abdul");
  });

  test("is cut at the size limit", () => {
    for (let i = 0; i < 30; i++) store.write({ subject: `pref.rule_${i}`, value: "x".repeat(40), source: "owner_said" });
    const text = memoryBlock(store)!.text;
    expect(text.length).toBeLessThan(MEMORY_MAX_CHARS + 60);
    expect(text).toEndWith("(more: use memory_search)");
  });
});
