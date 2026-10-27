import { describe, expect, test } from "bun:test";
import { renderMarkdown } from "../../src/ui/markdown";
import { setColor } from "../../src/ui/theme";
import { callLine, doneLine, resultSummary, resultText, ToolLog, toolName, toolSummary } from "../../src/views/tool-log";
import {
  bodyRows,
  clean,
  initialTranscript,
  parseInput,
  reduceTranscript,
  transcriptLines,
  type TranscriptState,
} from "../../src/views/transcript";

const strip = (t: string) => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

describe("ToolLog.record (Zeta engine events)", () => {
  test("a call, then its result on the same entry", () => {
    const log = new ToolLog();
    const call = { id: "c1", name: "Read", args: { file_path: "a.ts" } };
    expect(log.record({ kind: "text", text: "Reading." })).toEqual([{ kind: "text", text: "Reading." }]);
    const [started] = log.record({ kind: "call", call });
    expect(started).toMatchObject({ kind: "call", call: { id: "c1", name: "Read", input: { file_path: "a.ts" } } });
    expect(log.running()).toHaveLength(1);
    const [done] = log.record({ kind: "result", call, output: "1\tx\n2\ty", isError: false });
    expect(done).toMatchObject({ kind: "result", call: { id: "c1", output: "1\tx\n2\ty", error: false } });
    expect(log.running()).toHaveLength(0);
    expect(log.record({ kind: "result", call: { ...call, id: "unknown" }, output: "", isError: false })).toEqual([]);
  });
});

const assistant = (content: unknown[], parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content } }) as never;
const user = (content: unknown[]) => ({ type: "user", parent_tool_use_id: null, message: { content } }) as never;
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, is_error = false) => ({ type: "tool_result", tool_use_id: id, content, is_error });

describe("tool summary", () => {
  test("prefers the description, then the main argument", () => {
    expect(toolSummary("Bash", { command: "ls -la", description: "List files" })).toBe("List files");
    expect(toolSummary("Bash", { command: "ls -la" })).toBe("ls -la");
    expect(toolSummary("Read", { file_path: "src/index.ts" })).toBe("src/index.ts");
    expect(toolSummary("Grep", { pattern: "onMessage", path: "src" })).toBe("onMessage");
    expect(toolSummary("TodoWrite", {})).toBe("");
  });

  test("drops the MCP server prefix", () => {
    expect(toolName("mcp__zeta__memory_search")).toBe("memory_search");
    expect(toolName("Bash")).toBe("Bash");
  });

  test("result text and summary", () => {
    expect(resultText([{ type: "text", text: "a" }, { type: "image" }])).toBe("a\n[image]");
    const call = (output: string, error = false) => ({ id: "1", name: "Bash", input: {}, output, error });
    expect(resultSummary(call(""))).toBe("no output");
    expect(resultSummary(call("one line\n"))).toBe("one line");
    expect(resultSummary(call("a\nb\nc\n"))).toBe("3 lines");
    expect(resultSummary(call("not found\nmore", true))).toBe("error: not found");
  });
});

describe("ToolLog", () => {
  test("pairs results with their calls, and skips subagent text", () => {
    const log = new ToolLog();
    let changes = 0;
    log.subscribe(() => changes++);
    const first = log.add(assistant([{ type: "text", text: "Looking." }, use("a", "Bash", { command: "ls", description: "List" })]));
    expect(first.map((e) => e.kind)).toEqual(["text", "call"]);
    expect(log.running().map((c) => c.id)).toEqual(["a"]);

    const second = log.add(user([result("a", [{ type: "text", text: "x\ny" }])]));
    expect(second).toHaveLength(1);
    expect(log.calls[0]).toMatchObject({ output: "x\ny", error: false });
    expect(log.running()).toEqual([]);

    expect(log.add(assistant([{ type: "text", text: "inner" }], "a"))).toEqual([]);
    expect(changes).toBe(2);
    log.clear();
    expect(log.calls).toEqual([]);
  });

  test("REPL lines", () => {
    setColor(false);
    const call = { id: "1", name: "Bash", input: { command: "ls", description: "List files" }, output: "a\nb" };
    expect(callLine(call)).toBe("● Bash  List files");
    expect(doneLine(call, false)).toBe("  ⎿ 2 lines (ctrl+o)");
    expect(doneLine({ ...call, output: "a" }, true)).toBe("  ⎿ Bash: a");
  });
});

describe("transcript", () => {
  const calls = [
    { id: "a", name: "Bash", input: { command: "ls", description: "List" }, output: "one\ntwo\nthree" },
    { id: "b", name: "Read", input: { file_path: "x.ts" }, output: "1\n2" },
    { id: "c", name: "Grep", input: { pattern: "foo" } },
  ];
  const state = (o: Partial<TranscriptState> = {}): TranscriptState => ({ sel: 0, open: new Set(), top: 0, follow: false, ...o });

  test("clean removes escape codes and control characters", () => {
    expect(clean("\x1b[31mred\x1b[0m\r\nnext\tx\x07")).toBe("red\nnext  x");
  });

  test("open calls show the input and the output", () => {
    setColor(false);
    const rows = bodyRows(calls, state({ open: new Set(["a"]) }), 80).map((r) => r.text);
    expect(rows[0]).toContain("▸ ● Bash  List");
    expect(rows.slice(1, 5)).toEqual(["    $ ls", "    one", "    two", "    three"]);
    expect(rows.at(-1)).toContain("Grep  foo  · running…");
  });

  test("opens on the last call", () => {
    const s = initialTranscript(calls, 80, 24);
    expect(s.sel).toBe(2);
    expect([...s.open]).toEqual(["c"]);
  });

  test("keys move, open and close; a click opens the row's call", () => {
    let s = state();
    s = reduceTranscript(s, { kind: "key", name: "down" }, calls, 80, 24).state;
    expect(s.sel).toBe(1);
    s = reduceTranscript(s, { kind: "key", name: "toggle" }, calls, 80, 24).state;
    expect(s.open.has("b")).toBe(true);
    s = reduceTranscript(s, { kind: "click", row: 0 }, calls, 80, 24).state;
    expect(s.sel).toBe(0);
    expect(s.open.has("a")).toBe(true);
    s = reduceTranscript(s, { kind: "click", row: 0 }, calls, 80, 24).state;
    expect(s.open.has("a")).toBe(false);
    expect(reduceTranscript(s, { kind: "key", name: "close" }, calls, 80, 24).close).toBe(true);
  });

  test("scrolls inside the body only", () => {
    const long = [{ id: "a", name: "Bash", input: { command: "seq 100" }, output: Array.from({ length: 100 }, (_, i) => `${i}`).join("\n") }];
    let s = state({ open: new Set(["a"]) });
    s = reduceTranscript(s, { kind: "wheel", step: 1 }, long, 80, 12).state;
    expect(s.top).toBe(3);
    s = reduceTranscript(s, { kind: "key", name: "pagedown" }, long, 80, 12).state;
    expect(s.top).toBe(13);
    s = reduceTranscript(s, { kind: "key", name: "end" }, long, 80, 12).state;
    expect(s.follow).toBe(true);
    s = reduceTranscript(s, { kind: "wheel", step: -1 }, long, 80, 12).state;
    expect(s.follow).toBe(false);
    const lines = transcriptLines(s, long, 80, 12).map(strip);
    expect(lines).toHaveLength(12);
    expect(lines[0]).toContain("transcript · 1 tool call");
    expect(lines.at(-1)).toContain("more ↓");
  });

  test("parses keys and SGR mouse input", () => {
    expect(parseInput("\x1b[A\x1b[B\r\x0f")).toEqual([
      { kind: "key", name: "up" },
      { kind: "key", name: "down" },
      { kind: "key", name: "toggle" },
      { kind: "key", name: "close" },
    ]);
    expect(parseInput("\x1b[<0;10;5M\x1b[<0;10;5m\x1b[<65;1;1M\x1b[<0;3;1M")).toEqual([
      { kind: "click", row: 3 },
      { kind: "wheel", step: 1 },
    ]);
  });
});

describe("markdown", () => {
  test("plain text when color is off, ANSI when on", () => {
    setColor(false);
    expect(renderMarkdown("**bold**")).toBe("**bold**");
    setColor(true);
    const out = renderMarkdown("# Title\n\n- **bold** item\n", 80);
    expect(out).toContain("\x1b[");
    expect(strip(out)).toContain("Title");
    expect(strip(out)).toContain("bold item");
    setColor(false);
  });
});
