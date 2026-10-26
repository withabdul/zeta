import { describe, expect, test } from "bun:test";
import { approvalText, parseCommand, resultLine, short } from "../../src/ui/format";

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

  test("queue keeps the full text; steer takes on or off", () => {
    expect(parseCommand("/queue")).toEqual({ kind: "queue" });
    expect(parseCommand("/queue  run the tests then  commit ")).toEqual({ kind: "queue", text: "run the tests then  commit" });
    expect(parseCommand("/steer")).toEqual({ kind: "steer" });
    expect(parseCommand("/steer on")).toEqual({ kind: "steer", on: true });
    expect(parseCommand("/steer off")).toEqual({ kind: "steer", on: false });
    expect(parseCommand("/steer maybe").kind).toBe("steer");
    expect(parseCommand("/steer maybe")).toHaveProperty("error");
    expect(parseCommand("/memory")).toEqual({ kind: "memory" });
    expect(parseCommand("/memory set pref.reply_length short and direct")).toEqual({
      kind: "memory",
      action: "set",
      subject: "pref.reply_length",
      value: "short and direct",
    });
    expect(parseCommand("/memory forget note.car")).toEqual({ kind: "memory", action: "forget", subject: "note.car" });
    expect(parseCommand("/memory history profile.timezone")).toEqual({ kind: "memory", action: "history", subject: "profile.timezone" });
    expect(parseCommand("/memory auto")).toEqual({ kind: "memory", action: "auto" });
    expect(parseCommand("/memory auto on")).toEqual({ kind: "memory", action: "auto", on: true });
    expect(parseCommand("/memory auto off")).toEqual({ kind: "memory", action: "auto", on: false });
    expect(parseCommand("/memory accept 2")).toEqual({ kind: "memory", action: "accept", n: 2 });
    expect(parseCommand("/memory reject 1")).toEqual({ kind: "memory", action: "reject", n: 1 });
    for (const action of ["review", "export", "import", "help"]) {
      expect(parseCommand(`/memory ${action}`)).toEqual({ kind: "memory", action } as never);
    }
    for (const bad of ["/memory set pref.x", "/memory forget", "/memory forget a b", "/memory drop x", "/memory auto maybe", "/memory accept 0", "/memory accept x", "/memory review now"]) {
      expect(parseCommand(bad)).toHaveProperty("error");
    }
  });

  test("other commands", () => {
    expect(parseCommand("/quit")).toEqual({ kind: "exit" });
    expect(parseCommand("/q")).toEqual({ kind: "exit" });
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
});
