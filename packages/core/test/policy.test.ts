import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import * as z from "zod";
import { PolicyEngine, type PolicyContext, splitShell, type ToolSpec } from "../src";

const shell: ToolSpec<{ command: string }> = {
  name: "run_shell",
  description: "Run a shell command.",
  args: z.object({ command: z.string() }),
  risk: "write-local",
  modes: ["assistant", "coding-edit", "coding-discovery"],
  output: { maxLines: 60, keep: "head+tail" },
  shellCommand: (a) => a.command,
  run: async () => ({ text: "" }),
};

const readFile: ToolSpec<{ path: string }> = {
  name: "read_file",
  description: "Read a file.",
  args: z.object({ path: z.string() }),
  risk: "read",
  modes: ["assistant", "coding-edit", "coding-discovery"],
  output: { maxLines: 100, keep: "head" },
  paths: (a) => [a.path],
  run: async () => ({ text: "" }),
};

const sendMessage: ToolSpec<{ to: string; text: string }> = {
  name: "send_message",
  description: "Send a message.",
  args: z.object({ to: z.string(), text: z.string() }),
  risk: "external",
  modes: ["assistant", "background"],
  output: { maxLines: 10, keep: "head" },
  run: async () => ({ text: "sent" }),
};

const cwd = mkdtempSync(path.join(tmpdir(), "zeta-policy-"));
mkdirSync(path.join(cwd, "build"));
const ctx: PolicyContext = { mode: "coding-edit", guarded: false, cwd };
const policy = new PolicyEngine([{ tool: "run_shell", decision: "allow" }]);
const sh = (command: string, c: PolicyContext = ctx) => policy.check(shell, { command }, c).kind;

describe("splitShell", () => {
  test("splits on separators and keeps quoted text", () => {
    expect(splitShell(`ls && rm -rf x; echo "a;b" | wc`)).toEqual(["ls", "rm -rf x", `echo "a;b"`, "wc"]);
  });
  test("adds subshell contents as parts", () => {
    expect(splitShell("echo $(cat .env)")).toContain("cat .env");
  });
});

describe("always-approval actions (D4)", () => {
  test("deploy needs approval even with an allow rule", () => {
    expect(sh("git push origin main")).toBe("ask");
    expect(sh("bunx vercel --prod deploy")).toBe("ask");
    expect(sh("git push origin feature-x")).toBe("allow");
  });

  test("secret file read needs approval", () => {
    expect(sh("cat .env")).toBe("ask");
    expect(sh("Get-Content .env.local")).toBe("ask");
    expect(sh("cat .env.example")).toBe("allow");
    expect(policy.check(readFile, { path: "config/.env" }, ctx).kind).toBe("ask");
    expect(policy.check(readFile, { path: "src/app.ts" }, ctx).kind).toBe("allow");
  });

  test("a change of Zeta's settings file needs approval, also with an allow rule; a read does not", () => {
    const writeFile: ToolSpec<{ path: string }> = { ...readFile, name: "write_file", risk: "write-local" };
    const allowAll = new PolicyEngine([{ tool: "*", decision: "allow" }]);
    const settings = path.join(homedir(), ".zeta", "config.json");
    expect(allowAll.check(writeFile, { path: "~/.zeta/config.json" }, ctx)).toEqual({ kind: "ask", reason: "Zeta settings file: ~/.zeta/config.json" });
    expect(allowAll.check(writeFile, { path: settings }, ctx).kind).toBe("ask");
    expect(allowAll.check(readFile, { path: settings }, ctx).kind).toBe("allow");
    expect(allowAll.check(writeFile, { path: path.join(homedir(), ".zeta", "other.json") }, ctx).kind).toBe("allow");
    expect(allowAll.check(shell, { command: `echo {} > ${settings}` }, ctx).kind).toBe("ask");
    expect(allowAll.check(shell, { command: "cat ~/.zeta/config.json" }, ctx).kind).toBe("ask");
  });

  test("secret read hidden in a chain or subshell needs approval", () => {
    expect(sh("ls && cat .env")).toBe("ask");
    expect(sh("echo $(cat .env)")).toBe("ask");
  });

  test("folder and mass delete need approval, single file delete does not", () => {
    expect(sh("rm -rf dist")).toBe("ask");
    expect(sh("rm -r dist")).toBe("ask");
    expect(sh("rmdir /s old")).toBe("ask");
    expect(sh("Remove-Item -Recurse old")).toBe("ask");
    expect(sh("rm *.log")).toBe("ask");
    expect(sh("rm a b c d e f g h i j k")).toBe("ask");
    expect(sh("rm build")).toBe("ask"); // existing folder
    expect(sh("git clean -fd")).toBe("ask");
    expect(sh("git reset --hard HEAD~1")).toBe("ask");
    expect(sh("rm notes.txt")).toBe("allow");
    expect(sh("Remove-Item -Force notes.txt")).toBe("allow");
  });

  test("disk-level commands are denied", () => {
    expect(sh("format c:")).toBe("deny");
  });
});

describe("modes and guarded mode", () => {
  test("tool outside its modes is masked with a deny", () => {
    const d = policy.check(sendMessage, { to: "x", text: "y" }, { ...ctx, mode: "coding-edit" });
    expect(d).toEqual({ kind: "deny", reason: "tool_not_available_in_mode: coding-edit" });
  });

  test("external action needs approval in guarded mode", () => {
    const allowAll = new PolicyEngine([{ tool: "*", decision: "allow" }]);
    const c = { ...ctx, mode: "assistant" as const };
    expect(allowAll.check(sendMessage, { to: "x", text: "y" }, c).kind).toBe("allow");
    expect(allowAll.check(sendMessage, { to: "x", text: "y" }, { ...c, guarded: true }).kind).toBe("ask");
  });

  test("guarded mode allows only read-only shell commands", () => {
    const g = { ...ctx, guarded: true };
    expect(sh("git status", g)).toBe("allow");
    expect(sh("bun install", g)).toBe("ask");
  });
});

describe("sender trust (05)", () => {
  const allowAll = new PolicyEngine([{ tool: "*", decision: "allow" }]);
  const c: PolicyContext = { ...ctx, mode: "assistant" };

  test("an allowed sender cannot do external actions, even with an allow rule", () => {
    const d = allowAll.check(sendMessage, { to: "x", text: "y" }, { ...c, sender: "allowed-sender" });
    expect(d).toEqual({ kind: "deny", reason: "sender_not_owner: external action" });
  });

  test("the owner, or no sender, keeps the normal rules", () => {
    expect(allowAll.check(sendMessage, { to: "x", text: "y" }, { ...c, sender: "owner" }).kind).toBe("allow");
    expect(allowAll.check(sendMessage, { to: "x", text: "y" }, c).kind).toBe("allow");
  });

  test("an allowed sender can still use read tools", () => {
    expect(allowAll.check(readFile, { path: "src/app.ts" }, { ...c, sender: "allowed-sender" }).kind).toBe("allow");
  });
});
