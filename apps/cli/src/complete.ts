import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { MODES } from "./format";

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
  { name: "new", detail: "start a new session" },
  { name: "cost", detail: "show the session cost" },
  { name: "help", detail: "show the commands" },
  { name: "exit", detail: "stop" },
];

export const HELP = [
  "Commands:",
  ...COMMANDS.map((c) => `  ${`/${c.name}${c.args ? ` ${c.args}` : ""}`.padEnd(14)}${c.detail}`),
  `Modes: ${MODES.join(", ")}`,
  "Type @ to attach a file, / for commands. Tab or Enter accepts a hint, Esc hides it.",
].join("\n");

const MAX_ITEMS = 8;
const IGNORED = new Set([".git", "node_modules"]);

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
  const starts = items.filter((t) => key(t).toLowerCase().startsWith(q));
  const contains = items.filter((t) => !key(t).toLowerCase().startsWith(q) && key(t).toLowerCase().includes(q));
  return [...starts, ...contains];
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
  const visible = entries.filter(
    (e) => (prefix.startsWith(".") || !e.name.startsWith(".")) && (!IGNORED.has(e.name) || (prefix !== "" && e.name.startsWith(prefix))),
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

function modeItems(query: string): Suggestion[] {
  return rank(MODES, (m) => m, query).map((m) => ({ value: m, label: m }));
}

/** Suggestions for the buffer at the cursor, or undefined when there is nothing to show. */
export function suggest(buffer: string, cursor: number, cwd: string): Suggestions | undefined {
  const mode = /^\/mode\s+(\S*)$/.exec(buffer.slice(0, cursor));
  if (mode) {
    const items = modeItems(mode[1]!);
    const start = cursor - mode[1]!.length;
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
