import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeCompleter } from "@zeta/core";
import { MemoryStore } from "../src/store";
import { reportLine, WRITER_MAX_CHARS, WRITER_SCHEMA, writeMemory, type WriterInput } from "../src/writer";

let store: MemoryStore;
beforeEach(() => (store = new MemoryStore(":memory:")));
afterEach(() => store.close());

const input = (extra: Partial<WriterInput> = {}): WriterInput => ({
  ownerText: "I live in Jakarta now. Keep replies short.",
  replyText: "Noted.",
  guarded: false,
  sessionId: "s1",
  model: "haiku",
  ...extra,
});

test("adds new facts, keeps same ones, suggests different ones, skips bad subjects", async () => {
  store.write({ subject: "profile.city", value: "Bandung", source: "owner_said" });
  store.write({ subject: "pref.language", value: "id", source: "owner_said" });
  const completer = new FakeCompleter([
    {
      facts: [
        { subject: "profile.city", value: "Jakarta", ownerSaid: true },
        { subject: "pref.reply_length", value: "short", ownerSaid: true },
        { subject: "pref.language", value: "id", ownerSaid: false },
        { subject: "Bad Key", value: "x", ownerSaid: true },
        { subject: "note.empty", value: "  ", ownerSaid: true },
      ],
      episode: { summary: "Owner moved to Jakarta.", tags: "profile", outcome: "done" },
    },
  ]);
  const r = await writeMemory(store, completer, input());
  expect(r).toEqual({ added: 1, suggested: 1, same: 1, skipped: 2, episode: true, costUsd: 0.001 });
  // A different value never replaces: the owner decides.
  expect(store.get("profile.city")?.value).toBe("Bandung");
  expect(store.pending()).toMatchObject([{ subject: "profile.city", value: "Jakarta", source: "owner_said" }]);
  expect(store.get("pref.reply_length")?.source).toBe("owner_said");
  expect(store.search("jakarta").episodes[0]).toMatchObject({ sessionId: "s1", outcome: "done" });
  expect(reportLine(r)).toBe("+1 fact · 1 suggestion (/memory review)");

  // The request: small model, the schema, the known subjects and the turn.
  const req = completer.requests[0]!;
  expect(req).toMatchObject({ model: "haiku", schema: WRITER_SCHEMA });
  expect(req.prompt).toContain("<known_subjects>\npref.language\nprofile.city\n</known_subjects>");
  expect(req.prompt).toContain("<owner>\nI live in Jakarta now.");
});

test("in a guarded session no fact is the owner's word", async () => {
  const completer = new FakeCompleter([{ facts: [{ subject: "note.car", value: "red", ownerSaid: true }], episode: null }]);
  const r = await writeMemory(store, completer, input({ guarded: true }));
  expect(r.episode).toBe(false);
  expect(store.get("note.car")?.source).toBe("inferred");
});

test("long texts are cut; bad output throws", async () => {
  const completer = new FakeCompleter([{ facts: [], episode: null }, { facts: "no" }]);
  const r = await writeMemory(store, completer, input({ replyText: "x".repeat(WRITER_MAX_CHARS + 500) }));
  expect(reportLine(r)).toBeUndefined();
  expect(completer.requests[0]!.prompt).toContain("(cut)");
  await expect(writeMemory(store, completer, input())).rejects.toThrow("bad output");
});
