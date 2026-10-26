import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/store";

let store: MemoryStore;
let clock = 0;
// Each call is one second later, so the order of values is clear.
const now = () => new Date(Date.UTC(2026, 9, 27, 0, 0, clock++));

beforeEach(() => {
  clock = 0;
  store = new MemoryStore(":memory:", now);
});
afterEach(() => store.close());

describe("write rule", () => {
  test("adds a fact with the kind from the subject", () => {
    const r = store.write({ subject: "profile.timezone", value: "Asia/Jakarta", source: "owner_said" });
    expect(r.status).toBe("added");
    expect(r.fact).toMatchObject({ kind: "profile", value: "Asia/Jakarta", source: "owner_said", confidence: 1, ns: "main" });
    expect(store.write({ subject: "pref.reply_language", value: "id", source: "inferred" }).fact).toMatchObject({ kind: "preference", confidence: 0.5 });
    expect(store.write({ subject: "note.car", value: "red", source: "owner_said" }).fact.kind).toBe("note");
  });

  test("same value marks the fact as used", () => {
    store.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
    const r = store.write({ subject: "profile.name", value: " Abdul ", source: "inferred" });
    expect(r.status).toBe("same");
    expect(r.fact.useCount).toBe(1);
    expect(r.fact.lastUsed).toBeDefined();
    expect(store.history("profile.name")).toHaveLength(1);
  });

  test("the owner replaces a value and the old fact is closed", () => {
    const first = store.write({ subject: "profile.timezone", value: "Asia/Jakarta", source: "owner_said" }).fact;
    const r = store.write({ subject: "profile.timezone", value: "Asia/Tokyo", source: "owner_said" });
    expect(r.status).toBe("replaced");
    expect(store.get("profile.timezone")?.value).toBe("Asia/Tokyo");
    const [old, current] = store.history("profile.timezone");
    expect(old).toMatchObject({ id: first.id, value: "Asia/Jakarta", supersededBy: r.fact.id });
    expect(old?.validTo).toBeDefined();
    expect(current?.validTo).toBeUndefined();
  });

  test("a value that is not the owner's does not replace", () => {
    store.write({ subject: "pref.reply_length", value: "short", source: "owner_said" });
    const r = store.write({ subject: "pref.reply_length", value: "long", source: "inferred" });
    expect(r).toMatchObject({ status: "conflict", proposed: "long" });
    expect(store.get("pref.reply_length")?.value).toBe("short");
    expect(store.history("pref.reply_length")).toHaveLength(1);
  });

  test("bad subjects and empty values are rejected", () => {
    for (const subject of ["timezone", "Profile.tz", "profile.", "profile tz", "profile.time-zone"]) {
      expect(() => store.write({ subject, value: "x", source: "owner_said" })).toThrow("invalid subject");
    }
    expect(() => store.write({ subject: "profile.tz", value: "  ", source: "owner_said" })).toThrow("empty value");
  });
});

test("invalidate closes the fact and keeps the history", () => {
  store.write({ subject: "note.car", value: "red", source: "owner_said" });
  expect(store.invalidate("note.car")).toBe(true);
  expect(store.get("note.car")).toBeUndefined();
  expect(store.history("note.car")).toHaveLength(1);
  expect(store.invalidate("note.car")).toBe(false);
  // A new value after a forget is a new fact.
  expect(store.write({ subject: "note.car", value: "blue", source: "inferred" }).status).toBe("added");
});

test("current lists valid facts by kind", () => {
  store.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
  store.write({ subject: "pref.reply_language", value: "id", source: "owner_said" });
  store.write({ subject: "note.car", value: "red", source: "owner_said" });
  store.invalidate("note.car");
  expect(store.current().map((f) => f.subject)).toEqual(["pref.reply_language", "profile.name"]);
  expect(store.current(undefined, "profile").map((f) => f.subject)).toEqual(["profile.name"]);
});

test("namespaces stay apart", () => {
  store.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
  store.write({ subject: "profile.name", value: "Child", source: "inferred", ns: "agent.child" });
  expect(store.get("profile.name")?.value).toBe("Abdul");
  expect(store.get("profile.name", "agent.child")?.value).toBe("Child");
  expect(store.current("agent.child")).toHaveLength(1);
});

describe("search", () => {
  test("facts by word, most words first", () => {
    store.write({ subject: "profile.timezone", value: "Asia/Jakarta", source: "owner_said" });
    store.write({ subject: "note.trip", value: "Trip to Jakarta in December", source: "owner_said" });
    store.write({ subject: "note.car", value: "red", source: "owner_said" });
    const r = store.search("jakarta trip");
    expect(r.facts.map((f) => f.subject)).toEqual(["note.trip", "profile.timezone"]);
    expect(store.search("   ").facts).toEqual([]);
  });

  test("episodes by FTS5", () => {
    const e = store.addEpisode({ summary: "Fixed the login bug in zeta", tags: "coding" });
    store.addEpisode({ summary: "Planned the trip", tags: "travel" });
    expect(store.search("login").episodes.map((x) => x.id)).toEqual([e.id]);
    // FTS5 syntax in the text is quoted, so it does not throw.
    expect(store.search('login" OR (').episodes).toHaveLength(1);
    expect(store.search("travel").episodes).toHaveLength(1);
  });

  test("only the namespace of the query", () => {
    store.addEpisode({ summary: "Child work", ns: "agent.child" });
    expect(store.search("child").episodes).toHaveLength(0);
    expect(store.search("child", "agent.child").episodes).toHaveLength(1);
  });
});

test("the file keeps facts between opens", () => {
  const dir = mkdtempSync(join(tmpdir(), "zeta-memory-"));
  const path = join(dir, "sub", "memory.db");
  try {
    const a = new MemoryStore(path);
    a.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
    a.close();
    const b = new MemoryStore(path);
    expect(b.get("profile.name")?.value).toBe("Abdul");
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
