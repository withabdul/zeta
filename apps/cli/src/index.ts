#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { CONFIG_PATH } from "@zeta/config";
import type { Mode } from "@zeta/core";
import { App } from "./app/app";
import { printWelcome, runRepl } from "./app/repl";
import { SERVICE_ACTIONS, serviceCommand, type ServiceAction } from "./service";
import { skillsLines, syncCommand } from "./skills";
import { SECTION_ALIASES, SECTION_INFO, SECTIONS, type SetupSection } from "./setup/flow";
import { setupCommand } from "./setup/run";
import { MODES } from "./ui/format";
import { syncTerminalOutput } from "./ui/term";

// Minimal REPL for AgentSdkEngine (02, D10). The daemon and Telegram come later.
// `zeta daemon` runs the Telegram daemon. `zeta setup [--full | --minimal | <section>...]` asks for the settings; the first launch without ~/.zeta/config.json offers it.
// `zeta daemon --supervise` starts the daemon again after an exit (log in ~/.zeta/logs/daemon.log).
// `zeta service install | uninstall | status | logs` runs the daemon as a systemd service (Linux) or at login (Windows).
// `zeta skills [list]` lists the skills; `zeta skills sync [name...] [--all] [--from <dir>]` copies skills from ~/.agents/skills.

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mode: { type: "string", default: "assistant" },
    model: { type: "string" },
    cwd: { type: "string", default: process.cwd() },
    full: { type: "boolean", default: false },
    minimal: { type: "boolean", default: false },
    supervise: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    from: { type: "string" },
  },
});

if (!MODES.includes(values.mode as Mode)) {
  console.error(`unknown mode: ${values.mode}. Use one of: ${MODES.join(", ")}`);
  process.exit(1);
}
const [command, ...names] = positionals;
if (command !== undefined && command !== "setup" && command !== "daemon" && command !== "service" && command !== "skills") {
  console.error(`unknown command: ${command}. Commands: setup, daemon, service, skills`);
  process.exit(1);
}
if ((values.all || values.from !== undefined) && command !== "skills") {
  console.error("--all and --from are options of zeta skills sync");
  process.exit(1);
}
if (command === "skills") {
  const [action = "list", ...rest] = names;
  if (action === "list" && !rest.length && !values.all && values.from === undefined) {
    console.log(skillsLines(values.cwd).join("\n"));
    process.exit(0);
  }
  if (action !== "sync" || (values.all && rest.length)) {
    console.error("usage: zeta skills [list]\n       zeta skills sync [name...] [--all] [--from <dir>]   (default --from ~/.agents/skills)");
    process.exit(1);
  }
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  process.exit(await syncCommand({ names: rest, all: values.all, from: values.from, interactive }));
}
if (command === "service") {
  const [action, ...rest] = names;
  if (!(SERVICE_ACTIONS as readonly string[]).includes(action ?? "") || rest.length) {
    console.error(`usage: zeta service ${SERVICE_ACTIONS.join(" | ")}`);
    process.exit(1);
  }
  process.exit(await serviceCommand(action as ServiceAction));
}
if (command === "daemon") {
  if (names.length || values.full || values.minimal) {
    console.error("zeta daemon takes no arguments except --supervise");
    process.exit(1);
  }
  // Loaded only here: the CLI does not need Telegram and the scheduler.
  const { runDaemon, runSupervisor } = await import("@zeta/daemon");
  if (values.supervise) await runSupervisor([process.execPath, Bun.main, "daemon"]);
  else await runDaemon();
  await new Promise(() => {}); // The daemon runs until a signal stops it.
}
if (values.full && values.minimal) {
  console.error("use --full or --minimal, not both");
  process.exit(1);
}
if (names.length && (values.full || values.minimal)) {
  console.error("use sections or --full / --minimal, not both");
  process.exit(1);
}
const sections: SetupSection[] = [];
for (const name of names) {
  const section = SECTION_ALIASES[name] ?? (SECTIONS as readonly string[]).find((s) => s === name);
  if (!section) {
    console.error(`unknown setup section: ${name}\n${SECTIONS.map((s) => `  ${s.padEnd(10)}${SECTION_INFO[s]}`).join("\n")}`);
    process.exit(1);
  }
  sections.push(section as SetupSection);
}

syncTerminalOutput();

const app = new App({ mode: values.mode as Mode, model: values.model, cwd: values.cwd });
const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

if (command === "setup") {
  if (!interactive) {
    console.error("zeta setup needs a terminal");
    process.exit(1);
  }
  await setupCommand(app, { mode: values.full ? "full" : values.minimal ? "minimal" : undefined, sections: sections.length ? sections : undefined });
  process.exit(0);
}
if (interactive && !existsSync(CONFIG_PATH)) await setupCommand(app, { firstRun: true });

printWelcome(app);
app.watchConfig();
await runRepl(app);
app.closeConfigWatch();

process.exit(0);
