import { describe, expect, test } from "bun:test";
import { approvalText, parseCommand, progressLines, resultLine, short } from "../src/format";

describe("parseCommand", () => {
  test("plain text is a prompt", () => {
    expect(parseCommand("  fix the test ")).toEqual({ kind: "prompt", text: "fix the test" });
    expect(parseCommand("   ")).toEqual({ kind: "empty" });
  });

  test("mode command checks the name", () => {
    expect(parseCommand("/mode coding-edit")).toEqual({ kind: "mode", mode: "coding-edit" });
    expect(parseCommand("/mode")).toEqual({ kind: "mode" });
    expect(parseCommand("/mode fast")).toEqual({ kind: "mode", error: "unknown mode: fast" });
    expect(parseCommand("/model")).toEqual({ kind: "model" });
    expect(parseCommand("/model opus")).toEqual({ kind: "model", model: "opus" });
    expect(parseCommand("/effort")).toEqual({ kind: "effort" });
    expect(parseCommand("/effort high")).toEqual({ kind: "effort", effort: "high" });
  });

  test("other commands", () => {
    expect(parseCommand("/quit")).toEqual({ kind: "exit" });
    expect(parseCommand("/cost")).toEqual({ kind: "cost" });
    expect(parseCommand("/foo")).toEqual({ kind: "unknown", name: "foo" });
  });
});

describe("format", () => {
  test("short cuts long values to one line", () => {
    expect(short("a\n  b")).toBe("a b");
    expect(short("x".repeat(10), 5)).toBe("xxxx…");
    expect(short({ command: "ls" })).toBe('{"command":"ls"}');
  });

  test("approval text shows tool, reason and args", () => {
    const t = approvalText({ sessionId: "s", tool: "Bash", args: { command: "cat .env" }, reason: "secret file: .env", guarded: false });
    expect(t).toContain("Bash");
    expect(t).toContain("secret file: .env");
    expect(t).toContain("cat .env");
  });

  test("result line", () => {
    expect(resultLine({ status: "done", text: "", steps: 3, costUsd: 0.01 }, 0.05, true)).toBe(
      "[done · 3 steps · $0.0100 · total $0.0500 · guarded]",
    );
    expect(resultLine({ status: "budget", text: "", steps: 40, costUsd: 1, reason: "error_max_turns" }, 1, false)).toBe(
      "[budget · 40 steps · $1.0000 · total $1.0000 · error_max_turns]",
    );
  });

  test("progress lines list tool calls only", () => {
    const msg = {
      type: "assistant",
      message: { content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "1", name: "Bash", input: { command: "ls" } }] },
    };
    expect(progressLines(msg as never)).toEqual(['→ Bash {"command":"ls"}']);
    expect(progressLines({ type: "system" } as never)).toEqual([]);
  });
});
