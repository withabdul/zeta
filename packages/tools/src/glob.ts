import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Mode, ToolSpec } from "@zeta/core";
import * as z from "zod";

// Glob that skips what the repository ignores. The Agent SDK Glob reads .gitignore only inside a git
// repository (ripgrep without --no-require-git); this one reads every .gitignore it finds.

const WORK: Mode[] = ["assistant", "coding-discovery", "coding-edit", "background"];
/** Skipped even without a .gitignore, unless the pattern names them. */
const ALWAYS_SKIP = new Set([".git", "node_modules"]);
export const GLOB_LIMIT = 100;

interface Rule {
  /** Directory of the ignore file, relative to the walk root, "" for the root. */
  base: string;
  glob: Bun.Glob;
  negate: boolean;
  dirOnly: boolean;
}

/** Rules of one ignore file (gitignore syntax). base is the directory of the file, relative to the walk root. */
export function parseIgnore(text: string, base: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    line = line.replace(/^\\([#!])/, "$1");
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    if (!line) continue;
    // A slash before the end anchors the pattern to the file's directory; else it matches at any depth.
    const anchored = line.includes("/");
    const pattern = anchored ? line.replace(/^\//, "") : `**/${line}`;
    rules.push({ base, glob: new Bun.Glob(pattern), negate, dirOnly });
  }
  return rules;
}

/**
 * Git's answer for one path (relative to the walk root, "/" separators): the last rule that matches wins.
 * Undefined when no rule matches, so an earlier list keeps its answer.
 */
export function ignoredBy(rules: Rule[], path: string, isDir: boolean): boolean | undefined {
  let ignored: boolean | undefined;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.base && !path.startsWith(`${r.base}/`)) continue;
    const rel = r.base ? path.slice(r.base.length + 1) : path;
    if (r.glob.match(rel)) ignored = !r.negate;
  }
  return ignored;
}

const slash = (p: string) => p.replaceAll("\\", "/");

async function readRules(file: string, base: string): Promise<Rule[]> {
  try {
    return parseIgnore(await readFile(file, "utf8"), base);
  } catch {
    return [];
  }
}

/**
 * Rules from the directories above root, up to the git root when there is one.
 * Their patterns are rewritten so they apply to paths under root.
 */
async function ancestorRules(root: string): Promise<{ rules: Rule[]; prefix: string }[]> {
  const chain: string[] = [];
  let dir = dirname(root);
  let gitRoot: string | undefined;
  while (true) {
    chain.unshift(dir);
    if (await stat(join(dir, ".git")).catch(() => undefined)) {
      gitRoot = dir;
      break;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // Without a repository above, only the walk root and below count (like a folder of its own).
  if (!gitRoot) return [];
  const out: { rules: Rule[]; prefix: string }[] = [];
  for (const d of chain.slice(chain.indexOf(gitRoot))) {
    const prefix = slash(relative(d, root));
    const rules = [...(await readRules(join(d, ".gitignore"), "")), ...(d === gitRoot ? await readRules(join(d, ".git/info/exclude"), "") : [])];
    if (rules.length) out.push({ rules, prefix });
  }
  return out;
}

/** Splits an absolute pattern into the directory before the first wildcard and the rest. */
export function splitPattern(pattern: string, base: string): { root: string; pattern: string } {
  const p = slash(pattern);
  if (!isAbsolute(pattern)) return { root: base, pattern: p };
  const parts = p.split("/");
  const wild = parts.findIndex((s) => /[*?[{]/.test(s));
  const fixed = wild === -1 ? parts.length - 1 : wild;
  return { root: resolve(parts.slice(0, fixed).join("/") || "/"), pattern: parts.slice(fixed).join("/") };
}

export interface GlobResult {
  files: string[];
  truncated: boolean;
}

/** Files under root that match pattern, newest first, without ignored files. */
export async function globFiles(pattern: string, root: string, limit = GLOB_LIMIT): Promise<GlobResult> {
  // Like the SDK Glob (ripgrep --glob): a pattern without a slash matches the file name at any depth.
  const match = new Bun.Glob(slash(pattern).includes("/") ? pattern : `**/${pattern}`);
  // Literal parts of the pattern ("node_modules/chalk/**") open the folders they name.
  const named = new Set(slash(pattern).split("/").filter((s) => s && !/[*?[{]/.test(s)));
  const above = await ancestorRules(root);
  const found: { path: string; mtime: number }[] = [];

  const skip = (rules: Rule[], rel: string, name: string, isDir: boolean) => {
    if (named.has(name)) return false;
    if (isDir && ALWAYS_SKIP.has(name)) return true;
    // Higher files first, so a deeper .gitignore (and a "!" rule in it) has the last word.
    let ignored: boolean | undefined;
    for (const a of above) ignored = ignoredBy(a.rules, a.prefix ? `${a.prefix}/${rel}` : rel, isDir) ?? ignored;
    return ignoredBy(rules, rel, isDir) ?? ignored ?? false;
  };

  async function walk(dir: string, rel: string, rules: Rule[]) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const own = entries.some((e) => e.name === ".gitignore" && e.isFile()) ? await readRules(join(dir, ".gitignore"), rel) : [];
    const all = own.length ? [...rules, ...own] : rules;
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      // Links to folders are not followed (loops, other trees).
      if (e.isDirectory()) {
        if (!skip(all, path, e.name, true)) await walk(join(dir, e.name), path, all);
      } else if ((e.isFile() || e.isSymbolicLink()) && match.match(path) && !skip(all, path, e.name, false)) {
        const s = await stat(join(dir, e.name)).catch(() => undefined);
        if (s?.isFile()) found.push({ path: join(dir, e.name), mtime: s.mtimeMs });
      }
    }
  }

  await walk(root, "", []);
  found.sort((a, b) => b.mtime - a.mtime);
  return { files: found.slice(0, limit).map((f) => f.path), truncated: found.length > limit };
}

const args = z.object({
  pattern: z.string().describe('The glob pattern, for example "**/*.ts" or "src/**/*.test.ts"'),
  path: z.string().optional().describe("The directory to search in. Default: the current directory"),
});

export const globTool: ToolSpec<z.infer<typeof args>> = {
  name: "Glob",
  description: [
    'Find files by name with a glob pattern, such as "**/*.js" or "src/**/*.ts".',
    'A pattern without a slash matches the file name at any depth ("*.json" finds all JSON files).',
    "Returns file paths, newest first.",
    "Skips files that .gitignore ignores (also outside a git repository), and .git and node_modules,",
    'unless the pattern names them (for example "node_modules/zod/**").',
  ].join(" "),
  args,
  risk: "read",
  modes: WORK,
  // The tool cuts its own list at GLOB_LIMIT.
  output: { maxLines: GLOB_LIMIT + 10, keep: "head" },
  paths: (a) => (a.path ? [a.path] : []),
  async run(a, ctx) {
    const { root, pattern } = splitPattern(a.pattern, resolve(ctx.cwd, a.path ?? "."));
    const st = await stat(root).catch(() => undefined);
    if (!st?.isDirectory()) return { text: `Directory not found: ${root}`, isError: true };
    const r = await globFiles(pattern, root);
    if (!r.files.length) return { text: "No files found" };
    const shown = r.files.map((f) => {
      const rel = relative(ctx.cwd, f);
      return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : f;
    });
    if (r.truncated) shown.push(`(Results are cut at ${GLOB_LIMIT}. Use a narrower path or pattern.)`);
    return { text: shown.join("\n") };
  },
};
