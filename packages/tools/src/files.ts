import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Mode, ToolSpec } from "@zeta/core";
import * as z from "zod";

// Read, Write and Edit for the Zeta engine. The Agent SDK engine uses the Claude Code tools of the same names.

const WORK: Mode[] = ["assistant", "coding-discovery", "coding-edit", "background"];
const EDIT: Mode[] = ["assistant", "coding-edit", "background"];
export const READ_LIMIT = 2000;
const LINE_MAX = 2000;
const FILE_MAX = 10 * 1024 * 1024;

const full = (cwd: string, path: string) => resolve(cwd, path);

/** Lines as `cat -n` shows them, from line `offset` (1-based). Long lines are cut. */
export function numberLines(text: string, offset = 1, limit = READ_LIMIT): { text: string; total: number; shown: number } {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const part = lines.slice(offset - 1, offset - 1 + limit);
  const width = String(offset + part.length - 1).length;
  const body = part.map((l, i) => `${String(offset + i).padStart(Math.max(width, 4))}\t${l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)}…` : l}`);
  return { text: body.join("\n"), total: lines.length, shown: part.length };
}

const readArgs = z.object({
  file_path: z.string().describe("The path of the file, absolute or relative to the current directory"),
  offset: z.number().int().min(1).optional().describe("The first line to read (1-based). Use it for large files"),
  limit: z.number().int().min(1).optional().describe(`The number of lines to read. Default ${READ_LIMIT}`),
});

export const readTool: ToolSpec<z.infer<typeof readArgs>> = {
  name: "Read",
  description: [
    `Read a text file. Returns up to ${READ_LIMIT} lines with line numbers ("   1<tab>text").`,
    "Use offset and limit for a part of a large file. Lines longer than 2000 characters are cut.",
    "Reads text only: not images, PDF or other binary files.",
  ].join(" "),
  args: readArgs,
  risk: "read",
  modes: WORK,
  // The tool cuts its own output at the limit.
  output: { maxLines: READ_LIMIT + 10, keep: "head" },
  paths: (a) => [a.file_path],
  async run(a, ctx) {
    const path = full(ctx.cwd, a.file_path);
    const st = await stat(path).catch(() => undefined);
    if (!st) return { text: `File not found: ${path}`, isError: true };
    if (st.isDirectory()) return { text: `${path} is a directory. Use Glob to list files.`, isError: true };
    if (st.size > FILE_MAX) return { text: `${path} is larger than 10 MB.`, isError: true };
    const buf = await readFile(path);
    if (buf.includes(0)) return { text: `${path} is a binary file.`, isError: true };
    const text = buf.toString("utf8");
    if (!text) return { text: "(empty file)" };
    const offset = a.offset ?? 1;
    const r = numberLines(text, offset, a.limit ?? READ_LIMIT);
    if (!r.shown) return { text: `The file has ${r.total} lines; offset ${offset} is after the end.`, isError: true };
    const end = offset + r.shown - 1;
    return { text: end < r.total ? `${r.text}\n(lines ${offset}-${end} of ${r.total}. Use offset to read more.)` : r.text };
  },
};

const writeArgs = z.object({
  file_path: z.string().describe("The path of the file, absolute or relative to the current directory"),
  content: z.string().describe("The full new content of the file"),
});

export const writeTool: ToolSpec<z.infer<typeof writeArgs>> = {
  name: "Write",
  description: "Write a file: a new file, or a full replacement of a file. Makes missing folders. For a change to a file, use Edit.",
  args: writeArgs,
  risk: "write-local",
  modes: EDIT,
  output: { maxLines: 5, keep: "head" },
  paths: (a) => [a.file_path],
  async run(a, ctx) {
    const path = full(ctx.cwd, a.file_path);
    if ((await stat(path).catch(() => undefined))?.isDirectory()) return { text: `${path} is a directory.`, isError: true };
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, a.content);
    return { text: `Wrote ${a.content.split("\n").length} lines to ${path}` };
  },
};

const editArgs = z.object({
  file_path: z.string().describe("The path of the file, absolute or relative to the current directory"),
  old_string: z.string().min(1).describe("The exact text to replace, with its indentation"),
  new_string: z.string().describe("The text that replaces it"),
  replace_all: z.boolean().optional().describe("Replace each occurrence. Default false: old_string must occur once"),
});

const count = (text: string, part: string) => text.split(part).length - 1;

/** The changed text, or an error. A file with CRLF line ends also matches old_string with LF. */
export function applyEdit(text: string, a: { old_string: string; new_string: string; replace_all?: boolean }): { text: string } | { error: string } {
  if (a.old_string === a.new_string) return { error: "old_string and new_string are the same." };
  let oldS = a.old_string;
  let newS = a.new_string;
  if (!text.includes(oldS) && text.includes("\r\n")) {
    oldS = oldS.replace(/\r?\n/g, "\r\n");
    newS = newS.replace(/\r?\n/g, "\r\n");
  }
  const n = count(text, oldS);
  if (n === 0) return { error: "old_string is not in the file. Read the file and copy the text exactly." };
  if (n > 1 && !a.replace_all) return { error: `old_string occurs ${n} times. Add lines around it to make it unique, or set replace_all.` };
  return { text: a.replace_all ? text.replaceAll(oldS, () => newS) : text.replace(oldS, () => newS) };
}

export const editTool: ToolSpec<z.infer<typeof editArgs>> = {
  name: "Edit",
  description: "Replace text in a file. old_string must occur once in the file, unless replace_all is set. Read the file first.",
  args: editArgs,
  risk: "write-local",
  modes: EDIT,
  output: { maxLines: 5, keep: "head" },
  paths: (a) => [a.file_path],
  async run(a, ctx) {
    const path = full(ctx.cwd, a.file_path);
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) return { text: `File not found: ${path}`, isError: true };
    const r = applyEdit(text, a);
    if ("error" in r) return { text: r.error, isError: true };
    await writeFile(path, r.text);
    return { text: `Edited ${path}` };
  },
};
