import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachMentions, ATTACH_LIMITS, mentions } from "../../src/input/attach";
import { activeToken, applySuggestion, suggest } from "../../src/input/complete";
import { initialState, reduce, workingLine, type EditorState, type Key } from "../../src/input/editor";
import { stripAnsi } from "../../src/ui/theme";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "zeta-cli-"));
  mkdirSync(join(dir, "src/core"), { recursive: true });
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "src/core/loop.ts"), "loop");
  writeFileSync(join(dir, "src/config.ts"), "config");
  writeFileSync(join(dir, ".env"), "SECRET=1");
  writeFileSync(join(dir, "big.txt"), Array.from({ length: 600 }, (_, i) => `line ${i + 1}`).join("\n"));
  writeFileSync(join(dir, "bin.dat"), Buffer.from([1, 0, 2]));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const labels = (b: string) => suggest(b, b.length, dir)?.items.map((i) => i.label);

describe("suggest", () => {
  test("token at the cursor", () => {
    expect(activeToken("/mo", 3)).toMatchObject({ kind: "command", query: "mo" });
    expect(activeToken("baca @src/co", 12)).toMatchObject({ kind: "file", query: "src/co", start: 5 });
    expect(activeToken("a /mo", 5)).toBeUndefined();
    expect(activeToken("email@x", 7)).toBeUndefined();
  });

  test("commands, and modes after /mode", () => {
    expect(labels("/")).toContain("/mode [name]");
    expect(labels("/ex")).toEqual(["/exit"]);
    expect(labels("/mode cod")).toEqual(["coding-discovery", "coding-edit"]);
    expect(labels("/steer o")).toEqual(["on", "off"]);
  });

  test("an exact name comes first: /q is not /queue", () => {
    expect(labels("/q")).toEqual(["/q", "/queue [text|clear]"]);
  });

  test("models after /model, from the loaded list", () => {
    const models = [{ value: "default" }, { value: "sonnet", detail: "Sonnet" }, { value: "opus" }];
    expect(suggest("/model so", 9, dir, { model: models })?.items).toEqual([{ value: "sonnet", label: "sonnet", detail: "Sonnet" }]);
    expect(suggest("/model ", 7, dir)).toBeUndefined();
    expect(suggest("/effort h", 9, dir, { effort: ["default", "low", "high", "xhigh"] })?.items.map((i) => i.value)).toEqual(["high", "xhigh"]);
  });

  test("files: directories first, hidden and node_modules only on request", () => {
    expect(labels("@")).toEqual(["src/", "big.txt", "bin.dat"]);
    expect(labels("@src/")).toEqual(["src/core/", "src/config.ts"]);
    expect(labels("@src/co")).toEqual(["src/core/", "src/config.ts"]);
    expect(labels("@.e")).toEqual([".env"]);
    expect(labels("@node")).toEqual(["node_modules/"]);
    expect(labels("@zzz")).toBeUndefined();
  });

  test("files: gitignored entries only on request", () => {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "dist"), { recursive: true });
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, ".gitignore"), "dist/\n*.log\n!keep.log\n");
    writeFileSync(join(repo, "app.log"), "");
    writeFileSync(join(repo, "keep.log"), "");
    writeFileSync(join(repo, "main.ts"), "");
    Bun.spawnSync(["git", "init", "-q"], { cwd: repo });
    expect(labels("@repo/")).toEqual(["repo/src/", "repo/keep.log", "repo/main.ts"]);
    expect(labels("@repo/di")).toEqual(["repo/dist/"]);
    expect(labels("@repo/app")).toEqual(["repo/app.log"]);
  });

  test("accept: a file adds a space, a directory keeps the list open", () => {
    const s = suggest("baca @src/co", 12, dir)!;
    expect(applySuggestion("baca @src/co", s, s.items[1]!)).toEqual({ buffer: "baca @src/config.ts ", cursor: 20 });
    expect(applySuggestion("baca @src/co", s, s.items[0]!)).toEqual({ buffer: "baca @src/core/", cursor: 15 });
  });
});

describe("editor reduce", () => {
  const sug = (b: string, c: number) => suggest(b, c, dir);
  const type = (s: EditorState, text: string) => [...text].reduce((st, ch) => reduce(st, ch, { sequence: ch }, sug).state, s);
  const key = (s: EditorState, k: Key) => reduce(s, undefined, k, sug);

  test("typing / opens the list; down + tab selects", () => {
    let s = type(initialState(), "/");
    expect(s.list?.items.length).toBeGreaterThan(1);
    s = key(s, { name: "down" }).state;
    s = key(s, { name: "tab" }).state;
    expect(s.buffer).toBe("/model ");
  });

  test("enter on a command without args submits it", () => {
    const r = key(type(initialState(), "/cos"), { name: "return" });
    expect(r.done).toEqual({ kind: "submit", line: "/cost " });
  });

  test("enter on /mode keeps editing and shows the modes", () => {
    const r = key(type(initialState(), "/mo"), { name: "return" });
    expect(r.done).toBeUndefined();
    expect(r.state.buffer).toBe("/mode ");
    expect(r.state.list?.items[0]?.label).toBe("chat");
  });

  test("enter on /q submits it", () => {
    const r = key(type(initialState(), "/q"), { name: "return" });
    expect(r.done).toEqual({ kind: "submit", line: "/q " });
  });

  test("enter on a fully typed command with args submits it without args", () => {
    const r = key(type(initialState(), "/model"), { name: "return" });
    expect(r.done).toEqual({ kind: "submit", line: "/model" });
  });

  test("enter on a file inserts it; next enter submits", () => {
    let s = type(initialState(), "lihat @src/con");
    s = key(s, { name: "return" }).state;
    expect(s.buffer).toBe("lihat @src/config.ts ");
    expect(key(s, { name: "return" }).done).toEqual({ kind: "submit", line: "lihat @src/config.ts " });
  });

  test("escape hides the list; up/down then browse history", () => {
    let s = type(initialState(["first", "second"]), "/");
    s = key(s, { name: "escape" }).state;
    expect(s.list).toBeUndefined();
    s = key(s, { name: "up" }).state;
    expect(s.buffer).toBe("second");
  });

  test("ctrl+c clears a line, then ends on an empty line", () => {
    const s = type(initialState(), "abc");
    const r1 = key(s, { name: "c", ctrl: true });
    expect(r1.state.buffer).toBe("");
    expect(key(r1.state, { name: "c", ctrl: true }).done).toEqual({ kind: "eof" });
  });

  test("working line moves the spinner and counts seconds", () => {
    expect(stripAnsi(workingLine(0))).toBe("⠋ working… 0s · ctrl+o tool calls");
    expect(stripAnsi(workingLine(12_150))).toStartWith("⠙ working… 12s");
  });

  test("cursor edits", () => {
    let s = type(initialState(), "helo");
    s = key(s, { name: "left" }).state;
    s = type(s, "l");
    expect(s.buffer).toBe("hello");
    s = key(s, { name: "w", ctrl: true }).state;
    expect(s.buffer).toBe("o");
  });
});

describe("attachMentions", () => {
  const allow = async () => ({ allow: true });

  test("mentions are unique paths after @", () => {
    expect(mentions("lihat @a.ts dan @a.ts, email x@y")).toEqual(["a.ts", "a.ts,"]);
  });

  test("attaches a file and keeps other text", async () => {
    const r = await attachMentions("cek @src/config.ts dan @someone", dir, allow);
    expect(r.prompt).toContain('<file path="src/config.ts">\nconfig\n</file>');
    expect(r.notes).toEqual(["attached: src/config.ts"]);
  });

  test("policy deny means no content", async () => {
    const r = await attachMentions("cek @.env", dir, async () => ({ allow: false, reason: "denied_by_owner: secret file" }));
    expect(r.prompt).toBe("cek @.env");
    expect(r.prompt).not.toContain("SECRET");
    expect(r.notes[0]).toContain("denied_by_owner");
  });

  test("long files are cut, binary files are skipped", async () => {
    const r = await attachMentions("@big.txt @bin.dat", dir, allow);
    expect(r.prompt).toContain(`line ${ATTACH_LIMITS.maxLines}\n`);
    expect(r.prompt).not.toContain(`line ${ATTACH_LIMITS.maxLines + 1}\n`);
    expect(r.notes).toEqual([
      `attached: big.txt (truncated at line ${ATTACH_LIMITS.maxLines} of 600; use Read with offset to see the rest)`,
      "not attached: bin.dat (binary file)",
    ]);
  });
});
