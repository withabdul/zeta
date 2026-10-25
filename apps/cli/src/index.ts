#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { AgentSdkEngine, checkTool } from "@zeta/claude-agent";
import { OutputStore, PolicyEngine, Session, ToolRegistry, type ApprovalRequest, type Mode } from "@zeta/core";
import { attachMentions } from "./attach";
import { HELP, suggest } from "./complete";
import { readLine } from "./editor";
import { approvalText, MODES, parseCommand, progressLines, resultLine } from "./format";

// Minimal REPL for AgentSdkEngine (02, D10). The daemon and Telegram come later.

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "assistant-task" },
    model: { type: "string" },
    cwd: { type: "string", default: process.cwd() },
  },
});

if (!MODES.includes(values.mode as Mode)) {
  console.error(`unknown mode: ${values.mode}. Use one of: ${MODES.join(", ")}`);
  process.exit(1);
}

const dim = (t: string) => `\x1b[2m${t}\x1b[0m`;

async function approve(r: ApprovalRequest): Promise<boolean> {
  console.log(approvalText(r));
  const answer = await readLine("allow? [y/N] ");
  return /^y(es)?$/i.test(answer?.trim() ?? "");
}

const registry = new ToolRegistry();
const policy = new PolicyEngine();
const engine = new AgentSdkEngine({
  registry,
  policy,
  outputs: new OutputStore(),
  approve,
  model: values.model,
  onMessage: (msg) => progressLines(msg).forEach((l) => console.log(dim(l))),
});

const newSession = (mode: Mode) => new Session(crypto.randomUUID(), mode, values.cwd);
let session = newSession(values.mode as Mode);
let totalUsd = 0;
const history: string[] = [];

console.log(`zeta · ${engine.name} · mode ${session.mode} · ${session.cwd}`);
console.log(dim("/ for commands, @ for files"));

while (true) {
  const line = await readLine("> ", { suggest: (b, c) => suggest(b, c, session.cwd), history });
  if (line === null) break;
  if (line.trim() && history.at(-1) !== line) history.push(line);

  const cmd = parseCommand(line);
  if (cmd.kind === "exit") break;
  switch (cmd.kind) {
    case "empty":
      continue;
    case "help":
      console.log(HELP);
      continue;
    case "unknown":
      console.log(`unknown command: /${cmd.name}`);
      continue;
    case "cost":
      console.log(`session cost: $${totalUsd.toFixed(4)}`);
      continue;
    case "new":
      session = newSession(session.mode);
      totalUsd = 0;
      console.log("new session");
      continue;
    case "mode":
      if (cmd.error) console.log(cmd.error);
      else if (cmd.mode) session.mode = cmd.mode;
      console.log(`mode: ${session.mode}`);
      continue;
    case "prompt": {
      const s = session;
      const { prompt, notes } = await attachMentions(cmd.text, s.cwd, (path) =>
        checkTool({ registry, policy, approve }, s, "Read", { file_path: path }),
      );
      notes.forEach((n) => console.log(dim(n)));
      const r = await engine.runTurn(s, prompt);
      totalUsd += r.costUsd;
      if (r.text) console.log(r.text);
      console.log(dim(resultLine(r, totalUsd, s.guarded)));
    }
  }
}

process.exit(0);
