import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Mode, ToolSpec } from "@zeta/core";
import * as z from "zod";
import { parseSkillFile, scanSkills, SKILL_FILE, skillDirs, type SkillDir } from "./skills";

// load_skill (02, 07): level 2 of a skill. It reads the folders again at each call, so the
// body is the current file. The index in the system prompt stays as it was at the session start.

const ALL: Mode[] = ["chat", "assistant", "coding-discovery", "coding-edit", "background"];
/** The file list after the body names at most this many files. */
export const FILES_MAX = 50;
const DEPTH_MAX = 3;

const args = z.object({
  name: z.string().min(1).describe("The name of the skill, from the skills list in the system prompt"),
});

/** The files of a skill folder (not SKILL.md), relative and with / separators, sorted. */
function skillFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (path: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length > FILES_MAX) return;
      const full = join(path, e.name);
      if (e.isDirectory() && depth < DEPTH_MAX && !e.name.startsWith(".")) walk(full, depth + 1);
      else if (e.isFile() && full !== join(dir, SKILL_FILE)) out.push(relative(dir, full).replaceAll("\\", "/"));
    }
  };
  walk(dir, 1);
  return out;
}

/** dirs: the skill folders for a working directory. Undefined = ~/.zeta/skills and <cwd>/.zeta/skills. */
export function loadSkillTool(dirs: (cwd: string) => SkillDir[] = (cwd) => skillDirs(cwd)): ToolSpec<z.infer<typeof args>> {
  return {
    name: "load_skill",
    description: "Load the instructions of a skill from the skills list in the system prompt. Call it before you start a task that matches the skill.",
    args,
    risk: "read",
    modes: ALL,
    output: { maxLines: 1000, keep: "head" },
    async run(a, ctx) {
      const { skills } = scanSkills(dirs(ctx.cwd));
      const skill = skills.find((s) => s.name === a.name);
      if (!skill) {
        const names = skills.map((s) => s.name).join(", ");
        return { text: `No skill named ${a.name}. Skills: ${names || "none"}.`, isError: true };
      }
      let body: string;
      try {
        ({ body } = parseSkillFile(readFileSync(join(skill.dir, SKILL_FILE), "utf8")));
      } catch (e) {
        return { text: `Cannot read the skill ${a.name}: ${e instanceof Error ? e.message : String(e)}`, isError: true };
      }
      const files = skillFiles(skill.dir);
      const more = files.length > FILES_MAX ? `\n(more files: use Glob in the folder)` : "";
      const list = files.length ? `\nFiles:\n${files.slice(0, FILES_MAX).map((f) => `- ${f}`).join("\n")}${more}` : "";
      return { text: `<skill name="${skill.name}">\n${body || "(no instructions)"}\n</skill>\n\nSkill folder: ${skill.dir}${list}` };
    },
  };
}
