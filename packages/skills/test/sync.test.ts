import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanSkills } from "../src/skills";
import { applySync, folderHash, planSync, SYNC_FILE } from "../src/sync";

let root: string;
let from: string;
let to: string;

const skill = (base: string, folder: string, body = "Steps.") => {
  const dir = join(base, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\ndescription: The ${folder} skill.\n---\n${body}\n`);
  return dir;
};
const states = () => Object.fromEntries(planSync(from, to).items.map((i) => [i.name, i.state]));
const syncAll = () => applySync(planSync(from, to).items.filter((i) => i.state !== "foreign"), to, new Date("2026-10-30T00:00:00Z"));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zeta-sync-"));
  from = join(root, "agents");
  to = join(root, "zeta");
  mkdirSync(from);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("folderHash", () => {
  test("changes with a file's content or name, not with .git", () => {
    const dir = skill(root, "a");
    const h = folderHash(dir);
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, ".git", "HEAD"), "x");
    expect(folderHash(dir)).toBe(h);
    writeFileSync(join(dir, "ref.md"), "x");
    const h2 = folderHash(dir);
    expect(h2).not.toBe(h);
    rmSync(join(dir, "ref.md"));
    writeFileSync(join(dir, "other.md"), "x");
    expect(folderHash(dir)).not.toBe(h2);
  });
});

describe("planSync and applySync", () => {
  test("no source folder is an error", () => {
    expect(() => planSync(join(root, "none"), to)).toThrow("no skill folder");
  });

  test("new skills are copied with their files, and the record keeps them", () => {
    const src = skill(from, "report");
    mkdirSync(join(src, "scripts"));
    writeFileSync(join(src, "scripts", "make.sh"), "echo hi");
    expect(states()).toEqual({ report: "new" });
    syncAll();
    expect(readFileSync(join(to, "report", "scripts", "make.sh"), "utf8")).toBe("echo hi");
    const record = JSON.parse(readFileSync(join(to, SYNC_FILE), "utf8"));
    expect(record.report).toEqual({ from: src, hash: folderHash(src), at: "2026-10-30T00:00:00.000Z" });
    expect(states()).toEqual({ report: "same" });
    // The record and the copies do not become skills of their own.
    expect(scanSkills([{ path: to, source: "global" }]).skills.map((s) => s.name)).toEqual(["report"]);
  });

  test("cherry-pick: only the chosen items are copied", () => {
    skill(from, "a");
    skill(from, "b");
    applySync(planSync(from, to).items.filter((i) => i.name === "b"), to);
    expect(existsSync(join(to, "a"))).toBe(false);
    expect(states()).toEqual({ a: "new", b: "same" });
  });

  test("source changed = update; a sync replaces the copy, and a removed file goes", () => {
    const src = skill(from, "a");
    writeFileSync(join(src, "old.md"), "x");
    syncAll();
    rmSync(join(src, "old.md"));
    writeFileSync(join(src, "SKILL.md"), "---\ndescription: New.\n---\nNew steps.\n");
    expect(states()).toEqual({ a: "update" });
    syncAll();
    expect(readFileSync(join(to, "a", "SKILL.md"), "utf8")).toContain("New steps.");
    expect(existsSync(join(to, "a", "old.md"))).toBe(false);
    expect(states()).toEqual({ a: "same" });
  });

  test("copy changed = local; copy and source changed = edited", () => {
    const src = skill(from, "a");
    syncAll();
    writeFileSync(join(to, "a", "note.md"), "mine");
    expect(states()).toEqual({ a: "local" });
    writeFileSync(join(src, "SKILL.md"), "---\ndescription: New.\n---\nNew.\n");
    expect(states()).toEqual({ a: "edited" });
  });

  test("a folder that a sync did not make is foreign and is never changed", () => {
    skill(from, "a");
    skill(to, "a", "my own skill");
    expect(states()).toEqual({ a: "foreign" });
    expect(() => applySync(planSync(from, to).items, to)).toThrow("not made by a sync");
    expect(readFileSync(join(to, "a", "SKILL.md"), "utf8")).toContain("my own skill");
  });

  test("a deleted copy is new again", () => {
    skill(from, "a");
    syncAll();
    rmSync(join(to, "a"), { recursive: true });
    expect(states()).toEqual({ a: "new" });
  });

  test("a skill removed from the source is in gone, and its copy stays", () => {
    const src = skill(from, "a");
    syncAll();
    rmSync(src, { recursive: true });
    const plan = planSync(from, to);
    expect(plan.items).toEqual([]);
    expect(plan.gone).toEqual(["a"]);
    expect(existsSync(join(to, "a", "SKILL.md"))).toBe(true);
  });

  test("bad source skills are notes, not items", () => {
    mkdirSync(join(from, "bad"));
    writeFileSync(join(from, "bad", "SKILL.md"), "no front matter");
    const plan = planSync(from, to);
    expect(plan.items).toEqual([]);
    expect(plan.notes[0]).toContain("no front matter");
  });
});
