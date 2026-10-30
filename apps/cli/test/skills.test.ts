import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncCommand } from "../src/skills";

let root: string;
let from: string;
let to: string;
let logs: string[];
let spies: { mockRestore(): void }[];

const skill = (base: string, folder: string, body = "Steps.") => {
  mkdirSync(join(base, folder), { recursive: true });
  writeFileSync(join(base, folder, "SKILL.md"), `---\ndescription: The ${folder} skill.\n---\n${body}\n`);
};
const sync = (o: { names?: string[]; all?: boolean }) => syncCommand({ names: o.names ?? [], all: o.all ?? false, from, to, interactive: false });
// Colors off in tests is not assured: compare text without escape codes.
const text = () => logs.join("\n").replace(/\x1b\[[0-9;]*m/g, "");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zeta-cli-sync-"));
  from = join(root, "agents");
  to = join(root, "zeta");
  mkdirSync(from);
  logs = [];
  const log = (...a: unknown[]) => void logs.push(a.join(" "));
  spies = [spyOn(console, "log").mockImplementation(log), spyOn(console, "error").mockImplementation(log)];
});
afterEach(() => {
  for (const s of spies) s.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

describe("zeta skills sync", () => {
  test("names: only those skills", async () => {
    skill(from, "a");
    skill(from, "b");
    expect(await sync({ names: ["b"] })).toBe(0);
    expect(existsSync(join(to, "a"))).toBe(false);
    expect(existsSync(join(to, "b", "SKILL.md"))).toBe(true);
    expect(text()).toContain("b (new)");
  });

  test("an unknown name changes nothing", async () => {
    skill(from, "a");
    expect(await sync({ names: ["a", "nope"] })).toBe(1);
    expect(text()).toContain("nope");
    expect(existsSync(to)).toBe(false);
  });

  test("no names and no --all needs the picker, so a terminal", async () => {
    skill(from, "a");
    expect(await sync({})).toBe(1);
    expect(text()).toContain("--all");
  });

  test("--all: copies, then up to date; a foreign folder stays", async () => {
    skill(from, "a");
    skill(from, "mine");
    skill(to, "mine", "my own");
    expect(await sync({ all: true })).toBe(0);
    expect(text()).toContain("a (new)");
    expect(text()).toContain("mine: ");
    expect(readFileSync(join(to, "mine", "SKILL.md"), "utf8")).toContain("my own");
    logs = [];
    expect(await sync({ all: true })).toBe(0);
    expect(text()).toContain("a: up to date");
  });

  test("a changed copy is kept when there is no terminal to ask", async () => {
    skill(from, "a");
    await sync({ all: true });
    writeFileSync(join(to, "a", "note.md"), "mine");
    skill(from, "a", "New steps.");
    logs = [];
    expect(await sync({ names: ["a"] })).toBe(0);
    expect(text()).toContain("kept your change");
    expect(readFileSync(join(to, "a", "SKILL.md"), "utf8")).not.toContain("New steps.");
  });

  test("no source folder: exit 1", async () => {
    rmSync(from, { recursive: true });
    expect(await sync({ all: true })).toBe(1);
    expect(text()).toContain("no skill folder");
  });
});
