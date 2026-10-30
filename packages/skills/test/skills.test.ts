import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, sessionSkills, type ToolContext } from "@zeta/core";
import { INDEX_DESCRIPTION_MAX, parseSkillFile, scanSkills, skillDirs, skillsIndex, skillsPrompt } from "../src/skills";
import { FILES_MAX, loadSkillTool } from "../src/tool";

let root: string;
let home: string;
let cwd: string;

const skill = (base: string, folder: string, front: string, body = "Do the steps.") => {
  const dir = join(base, ".zeta", "skills", folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\n${front}\n---\n\n${body}\n`);
  return dir;
};
const scan = () => scanSkills(skillDirs(cwd, home));
const ctx = (): ToolContext => ({ cwd, mode: "assistant", prefs: new Map(), guarded: false });
const load = (name: string) => loadSkillTool((c) => skillDirs(c, home)).run({ name }, ctx());

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zeta-skills-"));
  home = join(root, "home");
  cwd = join(root, "repo");
  mkdirSync(home);
  mkdirSync(cwd);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("parseSkillFile", () => {
  test("front matter and body", () => {
    const r = parseSkillFile("---\nname: pdf\ndescription: >\n  Fill PDF\n  forms.\n---\n\n# PDF\nSteps.\n");
    expect(r.meta).toEqual({ name: "pdf", description: "Fill PDF forms.\n" });
    expect(r.body).toBe("# PDF\nSteps.");
  });

  test("CRLF line ends and a BOM", () => {
    expect(parseSkillFile("﻿---\r\nname: a\r\n---\r\nBody").body).toBe("Body");
  });

  test("no front matter is an error", () => {
    expect(() => parseSkillFile("# Only a body")).toThrow("no front matter");
  });
});

describe("scanSkills", () => {
  test("no folders: no skills", () => {
    expect(scan()).toEqual({ skills: [], notes: [] });
  });

  test("global and project skills, sorted by name", () => {
    skill(home, "write-report", "description: Write a weekly report.");
    skill(cwd, "deploy", "name: deploy\ndescription: Deploy this app.");
    expect(scan().skills.map((s) => [s.name, s.source])).toEqual([
      ["deploy", "project"],
      ["write-report", "global"],
    ]);
  });

  test("the project skill hides the global skill with the same name", () => {
    const g = skill(home, "deploy", "description: Global deploy.");
    skill(cwd, "deploy", "description: Project deploy.");
    const r = scan();
    expect(r.skills).toHaveLength(1);
    expect(r.skills[0]).toMatchObject({ source: "project", description: "Project deploy." });
    expect(r.notes).toEqual([`the project skill deploy hides the global skill in ${g}`]);
  });

  test("the same name two times in one folder: the first one stays", () => {
    skill(home, "a", "name: same\ndescription: First.");
    const second = skill(home, "b", "name: same\ndescription: Second.");
    const r = scan();
    expect(r.skills.map((s) => s.description)).toEqual(["First."]);
    expect(r.notes[0]).toContain(`skipped ${second}`);
  });

  test("bad skills are skipped with a note", () => {
    skill(home, "no-desc", "name: no-desc");
    skill(home, "Bad_Name", "description: x");
    const dir = join(home, ".zeta", "skills", "plain");
    mkdirSync(dir);
    writeFileSync(join(dir, "SKILL.md"), "no front matter");
    mkdirSync(join(home, ".zeta", "skills", "empty")); // No SKILL.md: not a skill, no note.
    const r = scan();
    expect(r.skills).toEqual([]);
    expect(r.notes).toHaveLength(3);
    expect(r.notes.join("\n")).toContain("no description");
    expect(r.notes.join("\n")).toContain('bad name "Bad_Name"');
    expect(r.notes.join("\n")).toContain("no front matter");
  });

  test("a project in the home folder has one folder only", () => {
    skill(home, "a", "description: A.");
    expect(skillDirs(home, home)).toHaveLength(1);
    expect(scanSkills(skillDirs(home, home)).notes).toEqual([]);
  });
});

describe("skillsPrompt", () => {
  test("no skills: empty", () => {
    expect(skillsPrompt([])).toBe("");
    expect(skillsIndex(cwd, home)).toBe("");
  });

  test("one line for each skill; a long description is cut", () => {
    skill(home, "short", "description: |\n  Two\n  lines.");
    skill(home, "long", `description: ${"x".repeat(400)}`);
    const text = skillsIndex(cwd, home);
    expect(text.startsWith("\n\n# Skills\n")).toBe(true);
    expect(text).toContain("load_skill");
    expect(text).toContain("- short: Two lines.");
    const line = text.split("\n").find((l) => l.startsWith("- long: "))!;
    expect(line.length).toBe("- long: ".length + INDEX_DESCRIPTION_MAX);
    expect(line.endsWith("…")).toBe(true);
  });
});

describe("sessionSkills", () => {
  test("read at the first turn, then frozen for the session", () => {
    skill(home, "a", "description: A.");
    const s = new Session("s1", "assistant", cwd);
    const index = (c: string) => skillsIndex(c, home);
    const first = sessionSkills(s, index);
    expect(first).toContain("- a: A.");
    skill(home, "b", "description: B.");
    expect(sessionSkills(s, index)).toBe(first);
    expect(sessionSkills(new Session("s2", "assistant", cwd), index)).toContain("- b: B.");
  });

  test("an engine without skills adds nothing", () => {
    expect(sessionSkills(new Session("s", "chat", cwd), undefined)).toBe("");
  });
});

describe("load_skill", () => {
  test("gives the body, the folder and its files", async () => {
    const dir = skill(home, "report", "description: Report.", "# Report\nRun scripts/make.sh.");
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "scripts", "make.sh"), "echo hi");
    writeFileSync(join(dir, "template.md"), "x");
    const out = await load("report");
    expect(out.isError).toBeUndefined();
    expect(out.text).toBe(`<skill name="report">\n# Report\nRun scripts/make.sh.\n</skill>\n\nSkill folder: ${dir}\nFiles:\n- scripts/make.sh\n- template.md`);
  });

  test("the project skill wins", async () => {
    skill(home, "deploy", "description: G.", "global body");
    skill(cwd, "deploy", "description: P.", "project body");
    expect((await load("deploy")).text).toContain("project body");
  });

  test("an unknown name names the skills", async () => {
    skill(home, "a", "description: A.");
    expect(await load("nope")).toEqual({ text: "No skill named nope. Skills: a.", isError: true });
  });

  test("a long file list is cut", async () => {
    const dir = skill(home, "many", "description: Many.");
    for (let i = 0; i < FILES_MAX + 5; i++) writeFileSync(join(dir, `f${String(i).padStart(3, "0")}.txt`), "");
    const text = (await load("many")).text;
    expect(text.split("\n").filter((l) => l.startsWith("- f"))).toHaveLength(FILES_MAX);
    expect(text).toContain("more files");
  });
});
