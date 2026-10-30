import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import { scanSkills } from "./skills";

// `zeta skills sync`: copies skills from another agent folder (default ~/.agents/skills) into ~/.zeta/skills.
// A record (.sync.json) keeps the hash of each copy, so a later sync can see what changed:
// the source (update), the copy (an edit of the owner: ask first), or both. A folder that the
// sync did not make is never changed. A skill removed from the source keeps its copy.

export const AGENTS_SKILLS = join(homedir(), ".agents", "skills");
export const ZETA_SKILLS = join(homedir(), ".zeta", "skills");
export const SYNC_FILE = ".sync.json";

/**
 * new: no copy in Zeta. same: the copy is the same as the source. update: the source changed, the copy did not.
 * local: the owner changed the copy, the source did not. edited: both changed (ask before overwrite).
 * foreign: a folder with this name is in Zeta and the sync did not make it (never changed).
 */
export type SyncState = "new" | "same" | "update" | "local" | "edited" | "foreign";

export interface SyncItem {
  name: string;
  description: string;
  /** The folder name, the same in the source and in Zeta. */
  folder: string;
  from: string;
  to: string;
  state: SyncState;
}

export interface SyncPlan {
  /** Sorted by name. */
  items: SyncItem[];
  /** Folders that a sync made and that are not in the source now. Their copies stay. */
  gone: string[];
  /** Source folders that are not good skills. */
  notes: string[];
}

interface RecordEntry {
  from: string;
  /** Hash of the copy when the sync wrote it. */
  hash: string;
  at: string;
}

type SyncRecord = Record<string, RecordEntry>;

/** One hash of the files of a folder (paths and bytes), so a change in any file changes it. .git is not part of it. */
export function folderHash(dir: string): string {
  const h = createHash("sha256");
  const walk = (path: string) => {
    for (const e of readdirSync(path, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name === ".git") continue;
      const full = join(path, e.name);
      // A link counts as its target, as the copy follows links.
      const st = e.isSymbolicLink() ? statSync(full, { throwIfNoEntry: false }) : e;
      if (st?.isDirectory()) walk(full);
      else if (st?.isFile()) {
        h.update(relative(dir, full).replaceAll("\\", "/")).update("\0");
        h.update(readFileSync(full)).update("\0");
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}

function readRecord(to: string): SyncRecord {
  try {
    const r = JSON.parse(readFileSync(join(to, SYNC_FILE), "utf8"));
    return r && typeof r === "object" && !Array.isArray(r) ? r : {};
  } catch {
    return {};
  }
}

function stateOf(from: string, to: string, entry: RecordEntry | undefined): SyncState {
  if (!existsSync(to)) return "new";
  if (!entry) return "foreign";
  const copy = folderHash(to);
  const source = folderHash(from);
  if (copy === source) return "same";
  if (copy === entry.hash) return "update";
  if (source === entry.hash) return "local";
  return "edited";
}

/** What a sync from `from` into `to` would do for each skill. Changes nothing. */
export function planSync(from = AGENTS_SKILLS, to = ZETA_SKILLS): SyncPlan {
  if (!existsSync(from)) throw new Error(`no skill folder at ${from}`);
  const record = readRecord(to);
  const { skills, notes } = scanSkills([{ path: from, source: "global" }]);
  const items = skills.map((s): SyncItem => {
    const folder = basename(s.dir);
    const dest = join(to, folder);
    return { name: s.name, description: s.description, folder, from: s.dir, to: dest, state: stateOf(s.dir, dest, record[folder]) };
  });
  const folders = new Set(items.map((i) => i.folder));
  const gone = Object.keys(record)
    .filter((f) => !folders.has(f) && existsSync(join(to, f)))
    .sort();
  return { items, gone, notes };
}

/**
 * Copies the items into Zeta and writes the record. The caller chooses the items: a "foreign" item is
 * refused, an "edited" item must have the owner's yes. A copy goes to a temporary folder first, so a
 * failed copy does not remove the old one.
 */
export function applySync(items: SyncItem[], to = ZETA_SKILLS, now = new Date()): void {
  mkdirSync(to, { recursive: true });
  const record = readRecord(to);
  for (const item of items) {
    if (item.state === "foreign") throw new Error(`${item.to} was not made by a sync: not changed`);
    if (item.state === "same") continue;
    const tmp = join(to, `.sync-tmp-${item.folder}`);
    rmSync(tmp, { recursive: true, force: true });
    cpSync(item.from, tmp, { recursive: true, dereference: true, filter: (src) => basename(src) !== ".git" });
    rmSync(item.to, { recursive: true, force: true });
    renameSync(tmp, item.to);
    record[item.folder] = { from: item.from, hash: folderHash(item.to), at: now.toISOString() };
  }
  writeFileSync(join(to, SYNC_FILE), `${JSON.stringify(record, null, 2)}\n`);
}
