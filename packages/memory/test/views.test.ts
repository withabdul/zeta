import { afterEach, beforeEach, expect, test } from "bun:test";
import { MemoryStore } from "../src/store";
import { applyDiff, diffViews, emptyDiff, parseView, renderView, VIEWS } from "../src/views";

let store: MemoryStore;
beforeEach(() => {
  store = new MemoryStore(":memory:");
  store.write({ subject: "profile.name", value: "Abdul", source: "owner_said" });
  store.write({ subject: "pref.reply_length", value: "short", source: "owner_said" });
  store.write({ subject: "note.car", value: "red", source: "inferred" });
});
afterEach(() => store.close());

const [user, memory] = VIEWS;

test("export: facts by section, one per line", () => {
  const text = renderView(store, user!);
  expect(text).toStartWith("# User\n");
  expect(text).toContain("## Profile\n\n- profile.name: Abdul\n");
  expect(text).toContain("## Preferences\n\n- pref.reply_length: short\n");
  expect(renderView(store, memory!)).toContain("## Notes\n\n- note.car: red\n\n## Entities\n\n(none)\n");
});

test("parse: fact lines only, later line wins", () => {
  const facts = parseView("# User\n\nsome text\n- profile.name: Abdul\n* pref.x:  a: b \n- Bad: x\n- profile.name: Abd\n- note.empty:\n");
  expect([...facts]).toEqual([
    ["profile.name", "Abd"],
    ["pref.x", "a: b"],
  ]);
});

test("export then import without edits changes nothing", () => {
  const texts = Object.fromEntries(VIEWS.map((v) => [v.file, renderView(store, v)]));
  expect(emptyDiff(diffViews(store, texts))).toBe(true);
});

test("import: added, changed and removed lines; a missing file changes nothing", () => {
  const edited = "## Profile\n- profile.name: Abdul R\n- profile.city: Jakarta\n## Preferences\n";
  const d = diffViews(store, { "USER.md": edited });
  expect(d).toEqual({
    added: [{ subject: "profile.city", value: "Jakarta" }],
    changed: [{ subject: "profile.name", from: "Abdul", value: "Abdul R" }],
    removed: [{ subject: "pref.reply_length", from: "short" }],
  });
  applyDiff(store, d);
  expect(store.get("profile.name")).toMatchObject({ value: "Abdul R", source: "owner_said" });
  expect(store.get("pref.reply_length")).toBeUndefined();
  // MEMORY.md was not given: note.car stays.
  expect(store.get("note.car")?.value).toBe("red");
});
