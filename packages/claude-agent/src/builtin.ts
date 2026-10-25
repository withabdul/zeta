import type { Mode, Risk, ToolSpec } from "@zeta/core";
import * as z from "zod";

// Policy descriptions of Claude Code built-in tools. The SDK runs them; Zeta only checks them (05).

const WORK: Mode[] = ["assistant", "coding-discovery", "coding-edit", "background"];
const EDIT: Mode[] = ["assistant", "coding-edit", "background"];
const ALL: Mode[] = ["chat", ...WORK];

function spec(name: string, risk: Risk, modes: Mode[], extra: Partial<ToolSpec<any>> = {}): ToolSpec<any> {
  return {
    name,
    description: `Claude Code built-in tool ${name}`,
    args: z.any(),
    risk,
    modes,
    output: { maxLines: 0, keep: "head" },
    run: async () => {
      throw new Error(`${name} is run by the Agent SDK, not by Zeta`);
    },
    ...extra,
  };
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const pathsOf = (...keys: string[]) => (a: Record<string, unknown>) =>
  keys.map((k) => str(a?.[k])).filter((p): p is string => p !== undefined);

const BUILTIN: Record<string, ToolSpec<any>> = {
  Bash: spec("Bash", "write-local", WORK, { shellCommand: (a) => str(a?.command) ?? "" }),
  Read: spec("Read", "read", WORK, { paths: pathsOf("file_path") }),
  Write: spec("Write", "write-local", EDIT, { paths: pathsOf("file_path") }),
  Edit: spec("Edit", "write-local", EDIT, { paths: pathsOf("file_path") }),
  MultiEdit: spec("MultiEdit", "write-local", EDIT, { paths: pathsOf("file_path") }),
  NotebookEdit: spec("NotebookEdit", "write-local", EDIT, { paths: pathsOf("notebook_path") }),
  Glob: spec("Glob", "read", WORK, { paths: pathsOf("path") }),
  Grep: spec("Grep", "read", WORK, { paths: pathsOf("path") }),
  WebFetch: spec("WebFetch", "read", ALL, { untrustedOutput: true }),
  WebSearch: spec("WebSearch", "read", ALL, { untrustedOutput: true }),
  TodoWrite: spec("TodoWrite", "read", ALL),
};

/**
 * Built-in tools Zeta enables by default.
 * No Glob: it reads .gitignore only inside a git repository. Zeta has its own (@zeta/tools).
 */
export const DEFAULT_BUILTIN_TOOLS = ["Bash", "Read", "Write", "Edit", "Grep", "WebFetch", "WebSearch", "TodoWrite"];

/** Unknown tools are treated as external: the owner approves them. */
export function builtinSpec(name: string): ToolSpec<any> {
  return BUILTIN[name] ?? spec(name, "external", ALL);
}
