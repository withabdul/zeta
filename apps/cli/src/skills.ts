import { AGENTS_SKILLS, applySync, planSync, scanSkills, skillDirs, ZETA_SKILLS, type SyncItem, type SyncState } from "@zeta/skills";
import { resolve } from "node:path";
import { dim, err, info } from "./app/screen";
import { checklist, terminalPrompter } from "./setup/prompter";
import { paint } from "./ui/theme";

// `zeta skills [list]` and `zeta skills sync [name...] [--all] [--from <dir>]`, and the /skills lines of the REPL.

const cut = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);

/** /skills: the skills that a new session in cwd gets, and the skill folders that were skipped. */
export function skillsLines(cwd: string, home?: string): string[] {
  const dirs = skillDirs(cwd, home);
  const { skills, notes } = scanSkills(dirs);
  const lines = skills.length ? skills.map((s) => `  ${paint(s.name, "accent")} ${dim(`(${s.source})`)} ${cut(s.description, 80)}`) : [dim("no skills")];
  for (const n of notes) lines.push(paint(n, "warn"));
  lines.push(dim(`folders: ${dirs.map((d) => d.path).join(", ")} · a change applies in a new session (/new)`));
  return lines;
}

/** The skills line of the start screen. Empty when there is no skill and no note. */
export function skillsSummary(cwd: string, home?: string): string[] {
  const { skills, notes } = scanSkills(skillDirs(cwd, home));
  if (!skills.length && !notes.length) return [];
  const project = skills.filter((s) => s.source === "project").map((s) => s.name);
  const from = project.length ? ` · from this project: ${project.join(", ")}` : "";
  return [`${info("skills", String(skills.length))}${dim(`${from} · /skills`)}`, ...notes.map((n) => paint(n, "warn"))];
}

export const STATE_LABELS: Record<SyncState, string> = {
  new: "new",
  same: "up to date",
  update: "update",
  local: "you changed the copy",
  edited: "you changed the copy, and the source changed",
  foreign: "not from a sync",
};

export interface SyncOptions {
  names: string[];
  all: boolean;
  /** Undefined = ~/.agents/skills. */
  from?: string;
  /** Undefined = ~/.zeta/skills. */
  to?: string;
  interactive: boolean;
}

/** Picks the skills, asks before it overwrites a changed copy, then copies. Returns the exit code. */
export async function syncCommand(o: SyncOptions): Promise<number> {
  const from = o.from ? resolve(o.from) : AGENTS_SKILLS;
  const to = o.to ?? ZETA_SKILLS;
  let plan;
  try {
    plan = planSync(from, to);
  } catch (e) {
    console.error(err(e instanceof Error ? e.message : String(e)));
    return 1;
  }
  for (const n of plan.notes) console.log(paint(n, "warn"));
  for (const f of plan.gone) console.log(dim(`${f}: not in ${from} now; the copy in ${to} stays`));
  if (!plan.items.length) {
    console.log(dim(`no skills in ${from}`));
    return 0;
  }

  let chosen: SyncItem[];
  if (o.names.length) {
    const unknown = o.names.filter((n) => !plan.items.some((i) => i.name === n || i.folder === n));
    if (unknown.length) {
      console.error(err(`not in ${from}: ${unknown.join(", ")}`));
      return 1;
    }
    chosen = plan.items.filter((i) => o.names.includes(i.name) || o.names.includes(i.folder));
  } else if (o.all) {
    chosen = plan.items;
  } else if (!o.interactive) {
    console.error(err("name the skills, or use --all: the picker needs a terminal"));
    return 1;
  } else {
    const options = plan.items.filter((i) => i.state !== "foreign");
    if (!options.length) {
      console.log(dim(`all skills of ${from} have a folder in ${to} that is not from a sync`));
      return 0;
    }
    try {
      chosen = await checklist(
        `Skills to copy from ${from}`,
        options.map((i) => ({ value: i, label: i.name, hint: `${STATE_LABELS[i.state]} · ${i.description}` })),
        options.map((i) => i.state === "update"),
      );
    } catch {
      console.log(dim("cancelled"));
      return 130;
    }
  }

  const apply: SyncItem[] = [];
  for (const item of chosen) {
    if (item.state === "foreign") console.log(paint(`${item.name}: ${item.to} is not from a sync; not changed`, "warn"));
    else if (item.state === "same") console.log(dim(`${item.name}: up to date`));
    else if (item.state === "local") console.log(dim(`${item.name}: the source did not change; your change stays`));
    else if (item.state === "edited") {
      const yes = o.interactive && (await terminalPrompter().confirm(`${item.name}: you changed ${item.to}. Replace it with the source?`, false).catch(() => false));
      if (yes) apply.push(item);
      else console.log(paint(`${item.name}: kept your change${o.interactive ? "" : " (a terminal is needed to ask)"}`, "warn"));
    } else apply.push(item);
  }
  if (!apply.length) return 0;
  try {
    applySync(apply, to);
  } catch (e) {
    console.error(err(`sync failed: ${e instanceof Error ? e.message : String(e)}`));
    return 1;
  }
  for (const item of apply) console.log(`${paint("✓", "ok")} ${item.name} ${dim(`(${item.state === "new" ? "new" : "updated"}) → ${item.to}`)}`);
  console.log(dim("a new session gets them (/new in the REPL)"));
  return 0;
}
