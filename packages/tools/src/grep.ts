import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { ProtectedRules, type Mode, type ToolSpec } from "@zeta/core";
import * as z from "zod";
import { globFiles } from "./glob";

// Grep for the Zeta engine: a JavaScript regular expression over the files that Glob finds (it skips ignored files).

const WORK: Mode[] = ["assistant", "coding-discovery", "coding-edit", "background"];
export const GREP_LIMIT = 200;
const FILE_MAX = 2 * 1024 * 1024;
const LINE_MAX = 500;

const args = z.object({
  pattern: z.string().describe("A JavaScript regular expression"),
  path: z.string().optional().describe("A file or a directory to search. Default: the current directory"),
  glob: z.string().optional().describe('Only files that match this glob, for example "*.ts" or "src/**/*.tsx"'),
  "-i": z.boolean().optional().describe("Ignore case"),
  output_mode: z
    .enum(["files_with_matches", "content", "count"])
    .optional()
    .describe('"files_with_matches" (default): file paths. "content": matching lines with line numbers. "count": matches per file'),
  head_limit: z.number().int().min(1).optional().describe(`The most lines or files to return. Default ${GREP_LIMIT}`),
});

type Args = z.infer<typeof args>;

const secrets = new ProtectedRules();

const show = (cwd: string, f: string) => {
  const rel = relative(cwd, f);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : f;
};

/** The result lines of a search. */
export async function grep(a: Args, cwd: string): Promise<{ lines: string[]; truncated: boolean } | { error: string }> {
  let re: RegExp;
  try {
    re = new RegExp(a.pattern, a["-i"] ? "i" : "");
  } catch (e) {
    return { error: `Invalid regular expression: ${e instanceof Error ? e.message : String(e)}` };
  }
  const root = resolve(cwd, a.path ?? ".");
  const st = await stat(root).catch(() => undefined);
  if (!st) return { error: `Path not found: ${root}` };
  const files = st.isFile() ? [root] : (await globFiles(a.glob ?? "**/*", root, Number.POSITIVE_INFINITY)).files;
  const mode = a.output_mode ?? "files_with_matches";
  const limit = a.head_limit ?? GREP_LIMIT;
  const lines: string[] = [];
  for (const f of files) {
    if (lines.length >= limit) return { lines, truncated: true };
    // A search of a folder must not show lines of secret files (05). A search of one secret file asks the owner (policy).
    if (!st.isFile() && secrets.isSecretPath(f, cwd)) continue;
    const s = await stat(f).catch(() => undefined);
    if (!s || s.size > FILE_MAX) continue;
    const buf = await readFile(f).catch(() => undefined);
    if (!buf || buf.includes(0)) continue;
    const name = show(cwd, f);
    let n = 0;
    for (const [i, line] of buf.toString("utf8").split(/\r?\n/).entries()) {
      if (!re.test(line)) continue;
      n++;
      if (mode === "files_with_matches") break;
      if (mode === "content") {
        if (lines.length >= limit) return { lines, truncated: true };
        lines.push(`${name}:${i + 1}:${line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line}`);
      }
    }
    if (n && mode === "files_with_matches") lines.push(name);
    if (n && mode === "count") lines.push(`${name}:${n}`);
  }
  return { lines, truncated: false };
}

export const grepTool: ToolSpec<Args> = {
  name: "Grep",
  description: [
    "Search the content of files with a regular expression (JavaScript syntax).",
    'Filter files with glob ("*.ts"). Skips files that .gitignore ignores, .git, node_modules and binary files.',
    'output_mode "files_with_matches" (default) gives paths; "content" gives path:line:text; "count" gives path:count.',
  ].join(" "),
  args,
  risk: "read",
  modes: WORK,
  // The tool cuts its own list at head_limit.
  output: { maxLines: GREP_LIMIT + 10, keep: "head" },
  paths: (a) => (a.path ? [a.path] : []),
  async run(a, ctx) {
    const r = await grep(a, ctx.cwd);
    if ("error" in r) return { text: r.error, isError: true };
    if (!r.lines.length) return { text: "No matches found" };
    if (r.truncated) r.lines.push(`(Results are cut at ${a.head_limit ?? GREP_LIMIT}. Use a narrower path, glob or pattern.)`);
    return { text: r.lines.join("\n") };
  },
};
