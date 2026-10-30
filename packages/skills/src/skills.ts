import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Skills (07): a folder with a SKILL.md (front matter + instructions) and optional files.
// Level 1: the index (name + one line) in the system prompt, frozen for each session.
// Level 2: the SKILL.md body, from load_skill. Level 3: files that the body names.

export const SKILL_FILE = "SKILL.md";
/** The index line of a skill has at most this many characters of its description. */
export const INDEX_DESCRIPTION_MAX = 250;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** global: ~/.zeta/skills. project: <cwd>/.zeta/skills. A project skill hides a global skill with the same name. */
export type SkillSource = "global" | "project";

export interface SkillDir {
  path: string;
  source: SkillSource;
}

export interface Skill {
  name: string;
  /** The description from the front matter, on one line. */
  description: string;
  source: SkillSource;
  /** The skill folder. */
  dir: string;
}

export interface SkillScan {
  /** Sorted by name. */
  skills: Skill[];
  /** Skipped folders and hidden global skills, for the owner. */
  notes: string[];
}

/** The skill folders for a working directory: global first, then the project. One folder when both are the same path. */
export function skillDirs(cwd: string, home = homedir()): SkillDir[] {
  const global = resolve(home, ".zeta", "skills");
  const project = resolve(cwd, ".zeta", "skills");
  return project === global ? [{ path: global, source: "global" }] : [{ path: global, source: "global" }, { path: project, source: "project" }];
}

/** The front matter values and the body of a SKILL.md. Throws when the front matter is missing or bad. */
export function parseSkillFile(text: string): { meta: Record<string, unknown>; body: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) throw new Error("no front matter (--- at the start and the end)");
  const meta = Bun.YAML.parse(m[1]!);
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error("the front matter is not a map");
  return { meta: meta as Record<string, unknown>, body: text.slice(m[0].length).trim() };
}

/** One skill folder, or an error text. The name is the front matter name, else the folder name. */
function readSkill(dir: string, folder: string, source: SkillSource): Skill | string {
  let meta: Record<string, unknown>;
  try {
    ({ meta } = parseSkillFile(readFileSync(join(dir, SKILL_FILE), "utf8")));
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  const name = meta.name ?? folder;
  if (typeof name !== "string" || !NAME.test(name)) return `bad name ${JSON.stringify(name)}: use lowercase letters, digits and -, at most 64 characters`;
  if (typeof meta.description !== "string" || !meta.description.trim()) return "no description in the front matter";
  return { name, description: meta.description.replace(/\s+/g, " ").trim(), source, dir };
}

/** Reads the skill folders. A later folder (the project) wins over an earlier one (global) for the same name. */
export function scanSkills(dirs: SkillDir[]): SkillScan {
  const byName = new Map<string, Skill>();
  const notes: string[] = [];
  for (const d of dirs) {
    let folders: string[];
    try {
      // A folder that starts with "." is not a skill (example: a temporary folder of a sync).
      folders = readdirSync(d.path, { withFileTypes: true })
        .filter((e) => !e.name.startsWith("."))
        .filter((e) => e.isDirectory() || (e.isSymbolicLink() && statSync(join(d.path, e.name), { throwIfNoEntry: false })?.isDirectory()))
        .map((e) => e.name)
        .sort();
    } catch {
      continue; // No folder: no skills from it.
    }
    for (const folder of folders) {
      const dir = join(d.path, folder);
      if (!statSync(join(dir, SKILL_FILE), { throwIfNoEntry: false })?.isFile()) continue;
      const s = readSkill(dir, folder, d.source);
      if (typeof s === "string") {
        notes.push(`skipped ${join(dir, SKILL_FILE)}: ${s}`);
        continue;
      }
      const old = byName.get(s.name);
      if (old?.source === s.source) {
        notes.push(`skipped ${dir}: the name ${s.name} is also used by ${old.dir}`);
        continue;
      }
      if (old) notes.push(`the ${s.source} skill ${s.name} hides the ${old.source} skill in ${old.dir}`);
      byName.set(s.name, s);
    }
  }
  return { skills: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), notes };
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The skills part of the system prompt (02 block 4): name + one line for each skill. Empty when there is no skill.
 * The engine adds it once for each session, so a skill added later is in the next session only.
 */
export function skillsPrompt(skills: Skill[]): string {
  if (!skills.length) return "";
  return [
    "\n\n# Skills",
    "- A skill has the instructions for one kind of task. Before you start a task that matches a skill below, call load_skill with its name, then follow its instructions.",
    "- A skill can name files in its folder. Read or run them only when its instructions tell you to.",
    "",
    ...skills.map((s) => `- ${s.name}: ${cut(s.description, INDEX_DESCRIPTION_MAX)}`),
  ].join("\n");
}

/** The skills part of the system prompt for a working directory. */
export function skillsIndex(cwd: string, home?: string): string {
  return skillsPrompt(scanSkills(skillDirs(cwd, home)).skills);
}
