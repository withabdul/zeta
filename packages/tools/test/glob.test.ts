import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { globFiles, globTool, ignoredBy, parseIgnore, splitPattern } from "../src/glob";

let dir: string;
const put = (path: string, text = "") => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const names = async (pattern: string, root = dir) =>
  (await globFiles(pattern, root)).files.map((f) => relative(root, f).replaceAll("\\", "/")).sort();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "zeta-glob-"));
  // A folder without .git, like a project copied from elsewhere.
  put("plain/.gitignore", "dist/\n*.log\n!keep.log\n/.astro\n");
  put("plain/src/a.ts");
  put("plain/src/.astro/b.ts"); // "/.astro" is anchored: only plain/.astro is ignored
  put("plain/.astro/c.ts");
  put("plain/dist/d.ts");
  put("plain/node_modules/lib/e.ts");
  put("plain/app.log");
  put("plain/keep.log");
  put("plain/sub/.gitignore", "*.gen.ts\n");
  put("plain/sub/f.ts");
  put("plain/sub/g.gen.ts");
  // A repository: rules from above the search root apply too.
  put("repo/.gitignore", "build/\n");
  mkdirSync(join(dir, "repo/.git"));
  put("repo/pkg/build/h.ts");
  put("repo/pkg/i.ts");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ignore rules", () => {
  test("gitignore syntax", () => {
    const rules = parseIgnore("# comment\n\nnode_modules/\n*.log\n!keep.log\n/root-only\nsrc/*.tmp\n\\#hash\n", "");
    expect(ignoredBy(rules, "a/node_modules", true)).toBe(true);
    expect(ignoredBy(rules, "a/node_modules", false)).toBeUndefined();
    expect(ignoredBy(rules, "x/app.log", false)).toBe(true);
    expect(ignoredBy(rules, "x/keep.log", false)).toBe(false);
    expect(ignoredBy(rules, "root-only", true)).toBe(true);
    expect(ignoredBy(rules, "a/root-only", true)).toBeUndefined();
    expect(ignoredBy(rules, "src/x.tmp", false)).toBe(true);
    expect(ignoredBy(rules, "lib/src/x.tmp", false)).toBeUndefined();
    expect(ignoredBy(rules, "#hash", false)).toBe(true);
  });

  test("rules of a nested file apply below its folder only", () => {
    const rules = parseIgnore("*.gen.ts\n", "sub");
    expect(ignoredBy(rules, "sub/x.gen.ts", false)).toBe(true);
    expect(ignoredBy(rules, "x.gen.ts", false)).toBeUndefined();
  });
});

describe("globFiles", () => {
  test("reads .gitignore without a git repository, and skips node_modules", async () => {
    expect(await names("**/*.ts", join(dir, "plain"))).toEqual(["src/.astro/b.ts", "src/a.ts", "sub/f.ts"]);
    expect(await names("*.log", join(dir, "plain"))).toEqual(["keep.log"]);
  });

  test("a pattern without a slash matches at any depth", async () => {
    expect(await names("*.ts", join(dir, "plain"))).toEqual(["src/.astro/b.ts", "src/a.ts", "sub/f.ts"]);
    expect(await names("src/*.ts", join(dir, "plain"))).toEqual(["src/a.ts"]);
  });

  test("a pattern that names an ignored folder opens it", async () => {
    expect(await names("node_modules/**/*.ts", join(dir, "plain"))).toEqual(["node_modules/lib/e.ts"]);
    expect(await names("dist/*.ts", join(dir, "plain"))).toEqual(["dist/d.ts"]);
  });

  test("rules above the search root count inside a repository", async () => {
    expect(await names("**/*.ts", join(dir, "repo/pkg"))).toEqual(["i.ts"]);
  });

  test("newest first, cut at the limit", async () => {
    utimesSync(join(dir, "plain/src/a.ts"), new Date(), new Date(Date.now() + 60_000));
    const r = await globFiles("**/*.ts", join(dir, "plain"), 2);
    expect(r.truncated).toBe(true);
    expect(r.files).toHaveLength(2);
    expect(r.files[0]).toEndWith("a.ts");
  });

  test("absolute patterns", () => {
    expect(splitPattern("src/*.ts", "/base")).toEqual({ root: "/base", pattern: "src/*.ts" });
    const abs = splitPattern(join(dir, "plain", "**", "*.ts"), "/base");
    expect(abs.root).toBe(join(dir, "plain"));
    expect(abs.pattern).toBe("**/*.ts");
  });
});

describe("globTool", () => {
  const ctx = () => ({ cwd: dir, mode: "assistant" as const, prefs: new Map<string, string>(), guarded: false });

  test("lists paths relative to the working directory", async () => {
    const r = await globTool.run({ pattern: "**/*.ts", path: "plain/sub" }, ctx());
    expect(r.text.replaceAll("\\", "/")).toBe("plain/sub/f.ts");
  });

  test("reports no match and a missing folder", async () => {
    expect((await globTool.run({ pattern: "*.zzz" }, ctx())).text).toBe("No files found");
    expect(await globTool.run({ pattern: "*", path: "nope" }, ctx())).toMatchObject({ isError: true });
  });
});
