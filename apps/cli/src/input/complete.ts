import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { MODES } from "../ui/format";
import { paint } from "../ui/theme";

export interface Suggestion {
  /** Text that replaces the token. */
  value: string;
  label: string;
  detail?: string;
  /** Directory or command with arguments: keep the list open after accept, add no space. */
  partial?: boolean;
}

export interface Suggestions {
  start: number;
  end: number;
  kind: "command" | "file";
  items: Suggestion[];
}

export const COMMANDS: { name: string; args?: string; detail: string }[] = [
  { name: "mode", args: "[name]", detail: "show or set the mode" },
  { name: "model", args: "[name]", detail: "select or set the model" },
  { name: "effort", args: "[level]", detail: "show or set the effort of the model" },
  { name: "queue", args: "[text|clear]", detail: "send a message after the agent stops; no text shows the queue" },
  { name: "steer", args: "[on|off]", detail: "messages typed while the agent works go in after its next tool call" },
  { name: "memory", args: "[action]", detail: "list memory; /memory help shows set, forget, review, auto, export, import" },
  { name: "new", detail: "start a new session" },
  { name: "compact", detail: "put the old messages of the session into a summary" },
  { name: "skills", detail: "list the skills in ~/.zeta/skills and .zeta/skills of the project" },
  { name: "cost", detail: "show the session cost" },
  { name: "help", detail: "show the commands" },
  { name: "exit", detail: "stop" },
  { name: "q", detail: "stop" },
];

export const HELP = [
  paint("Commands:", "section"),
  ...COMMANDS.map((c) => `  ${paint(`/${c.name}${c.args ? ` ${c.args}` : ""}`.padEnd(20), "accent")}${c.detail}`),
  `${paint("Modes:", "section")} ${MODES.join(", ")}`,
  paint("Type @ to attach a file, image or video, / for commands. Tab or Enter accepts a hint, Esc hides it.", "muted"),
  paint("Ctrl+J or Alt+Enter adds a new line; Enter sends. A paste with new lines stays in the input.", "muted"),
  paint("Ctrl+O shows the tool calls with their full output, also while the agent works.", "muted"),
  paint("While the agent works you can type: with steer on, Enter steers; with steer off, Enter queues.", "muted"),
].join("\n");

const MAX_ITEMS = 8;
const IGNORED = new Set([".git", "node_modules"]);
const IGNORE_TTL_MS = 2000;
const ignoreCache = new Map<string, { at: number; names: Set<string> }>();

/**
 * The names that git ignores in dir (.gitignore, .git/info/exclude, global excludes).
 * Empty outside a repository or without git. Hints run on each key, so the answer is kept for a moment.
 */
export function gitIgnored(dir: string, entries: { name: string; isDirectory(): boolean }[]): Set<string> {
  const hit = ignoreCache.get(dir);
  if (hit && Date.now() - hit.at < IGNORE_TTL_MS) return hit.names;
  // A trailing slash lets "dist/" patterns match; paths in .git make check-ignore fail.
  const paths = entries.filter((e) => !IGNORED.has(e.name)).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  let names = new Set<string>();
  try {
    const r = Bun.spawnSync(["git", "check-ignore", "-z", "--stdin"], { cwd: dir, stdin: Buffer.from(paths.join("\0")), stderr: "ignore" });
    // Exit 0: some paths are ignored. 1: none. 128: not a repository.
    if (r.exitCode === 0) names = new Set(r.stdout.toString().split("\0").filter(Boolean).map((p) => p.replace(/\/$/, "")));
  } catch {
    // No git: only IGNORED applies.
  }
  ignoreCache.set(dir, { at: Date.now(), names });
  return names;
}

/** The "/command" or "@path" token that ends at the cursor, if any. */
export function activeToken(buffer: string, cursor: number) {
  const before = buffer.slice(0, cursor);
  const start = before.search(/\S*$/);
  let end = cursor;
  while (end < buffer.length && !/\s/.test(buffer[end]!)) end++;
  const token = buffer.slice(start, cursor);
  if (start === 0 && token.startsWith("/")) return { kind: "command" as const, start, end, query: token.slice(1) };
  if (token.startsWith("@")) return { kind: "file" as const, start, end, query: token.slice(1) };
  return undefined;
}

function rank<T>(items: T[], key: (t: T) => string, query: string): T[] {
  const q = query.toLowerCase();
  // An exact name comes first, so "/q" runs /q and not /queue.
  const exact = items.filter((t) => q !== "" && key(t).toLowerCase() === q);
  const starts = items.filter((t) => !exact.includes(t) && key(t).toLowerCase().startsWith(q));
  const contains = items.filter((t) => !key(t).toLowerCase().startsWith(q) && key(t).toLowerCase().includes(q));
  return [...exact, ...starts, ...contains];
}

export function commandItems(query: string): Suggestion[] {
  return rank(COMMANDS, (c) => c.name, query).map((c) => ({
    value: c.args ? `/${c.name} ` : `/${c.name}`,
    label: `/${c.name}${c.args ? ` ${c.args}` : ""}`,
    detail: c.detail,
    partial: c.args !== undefined,
  }));
}

export function fileItems(query: string, cwd: string): Suggestion[] {
  const slash = Math.max(query.lastIndexOf("/"), query.lastIndexOf("\\"));
  const dirPart = query.slice(0, slash + 1);
  const prefix = query.slice(slash + 1);
  const dir = dirPart.startsWith("~") ? resolve(homedir(), dirPart.slice(1).replace(/^[/\\]/, "")) : resolve(cwd, dirPart || ".");

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  // Hidden and ignored entries show only when the typed name starts them.
  const ignored = gitIgnored(dir, entries);
  const visible = entries.filter(
    (e) =>
      (prefix.startsWith(".") || !e.name.startsWith(".")) &&
      ((!IGNORED.has(e.name) && !ignored.has(e.name)) || (prefix !== "" && e.name.startsWith(prefix))),
  );
  const sorted = visible.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  return rank(sorted, (e) => e.name, prefix)
    .slice(0, MAX_ITEMS)
    .map((e) => {
      const isDir = e.isDirectory();
      const path = `${dirPart}${e.name}${isDir ? "/" : ""}`;
      return { value: `@${path}`, label: path, partial: isDir };
    });
}

export interface ModelChoice {
  value: string;
  detail?: string;
}

/** Values for command arguments that are known only at run time. */
export interface ArgChoices {
  model?: ModelChoice[];
  /** Levels of the current model, "default" first. */
  effort?: string[];
}

function argItems(command: string, query: string, choices: ArgChoices): Suggestion[] {
  if (command === "mode") return rank(MODES, (m) => m, query).map((m) => ({ value: m, label: m }));
  if (command === "steer") return rank(["on", "off"], (v) => v, query).map((v) => ({ value: v, label: v }));
  if (command === "effort") return rank(choices.effort ?? [], (e) => e, query).map((e) => ({ value: e, label: e }));
  return rank(choices.model ?? [], (m) => m.value, query).map((m) => ({ value: m.value, label: m.value, detail: m.detail }));
}

/** Suggestions for the buffer at the cursor, or undefined when there is nothing to show. */
export function suggest(buffer: string, cursor: number, cwd: string, choices: ArgChoices = {}): Suggestions | undefined {
  const arg = /^\/(mode|model|effort|steer)\s+(\S*)$/.exec(buffer.slice(0, cursor));
  if (arg) {
    const items = argItems(arg[1]!, arg[2]!, choices);
    const start = cursor - arg[2]!.length;
    return items.length ? { start, end: buffer.length, kind: "command", items } : undefined;
  }
  const token = activeToken(buffer, cursor);
  if (!token) return undefined;
  const items = token.kind === "command" ? commandItems(token.query) : fileItems(token.query, cwd);
  return items.length ? { start: token.start, end: token.end, kind: token.kind, items } : undefined;
}

export function applySuggestion(buffer: string, s: Suggestions, item: Suggestion): { buffer: string; cursor: number } {
  const rest = buffer.slice(s.end);
  const insert = item.partial || rest.startsWith(" ") ? item.value : `${item.value} `;
  return { buffer: buffer.slice(0, s.start) + insert + rest, cursor: s.start + insert.length };
}
