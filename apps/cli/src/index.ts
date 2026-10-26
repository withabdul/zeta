#!/usr/bin/env bun
import { parseArgs } from "node:util";
import type { Mode } from "@zeta/core";
import { App } from "./app/app";
import { printWelcome, runRepl } from "./app/repl";
import { MODES } from "./ui/format";
import { syncTerminalOutput } from "./ui/term";

// Minimal REPL for AgentSdkEngine (02, D10). The daemon and Telegram come later.

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "assistant" },
    model: { type: "string" },
    cwd: { type: "string", default: process.cwd() },
  },
});

if (!MODES.includes(values.mode as Mode)) {
  console.error(`unknown mode: ${values.mode}. Use one of: ${MODES.join(", ")}`);
  process.exit(1);
}

syncTerminalOutput();

const app = new App({ mode: values.mode as Mode, model: values.model, cwd: values.cwd });
printWelcome(app);
await runRepl(app);

process.exit(0);
