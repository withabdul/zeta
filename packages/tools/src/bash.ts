import type { Mode, ToolSpec } from "@zeta/core";
import { defaultShell, runShell, type Shell } from "@zeta/runner";
import * as z from "zod";

// Bash for the Zeta engine. The name stays "Bash" (as in the Agent SDK) so the prompt and the policy rules are the same;
// the shell is the shell of the platform.

const WORK: Mode[] = ["assistant", "coding-discovery", "coding-edit", "background"];
const TIMEOUT_MS = 120_000;
const TIMEOUT_MAX_MS = 600_000;

const args = z.object({
  command: z.string().min(1).describe("The command line"),
  description: z.string().optional().describe("What the command does, in 5 to 10 words"),
  timeout: z.number().int().min(1000).max(TIMEOUT_MAX_MS).optional().describe(`Time limit in milliseconds. Default ${TIMEOUT_MS}, max ${TIMEOUT_MAX_MS}`),
});

export function bashTool(shell: Shell = defaultShell()): ToolSpec<z.infer<typeof args>> {
  return {
    name: "Bash",
    description: [
      `Run a command in ${shell.name}, in the current directory. Each call is a new shell: cd and variables do not stay.`,
      "The shell does not get Zeta's API keys. Output (stdout and stderr together) is cut when it is long.",
      "Do not use it to read or find files: use Read, Glob and Grep.",
    ].join(" "),
    args,
    risk: "write-local",
    modes: WORK,
    output: { maxLines: 300, keep: "head+tail" },
    shellCommand: (a) => a.command,
    async run(a, ctx) {
      const r = await runShell(a.command, { cwd: ctx.cwd, timeoutMs: a.timeout ?? TIMEOUT_MS, shell });
      const notes = [
        r.truncated ? "(output cut)" : "",
        r.timedOut ? `(stopped after ${a.timeout ?? TIMEOUT_MS} ms)` : r.code ? `(exit code ${r.code})` : "",
      ].filter(Boolean);
      const text = [r.output.replace(/\s+$/, ""), ...notes].filter(Boolean).join("\n") || "(no output)";
      return { text, isError: r.timedOut || r.code !== 0 };
    },
  };
}
