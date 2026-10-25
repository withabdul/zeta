#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { AgentSdkEngine, checkTool } from "@zeta/claude-agent";
import { OutputStore, PolicyEngine, Session, ToolRegistry, type ApprovalRequest, type Mode } from "@zeta/core";
import { globTool } from "@zeta/tools";
import { attachMentions } from "./attach";
import { HELP, suggest } from "./complete";
import { loadConfig, saveConfig } from "./config";
import { listenKeys, readLine } from "./editor";
import { approvalText, MODES, parseCommand, resultLine } from "./format";
import { renderMarkdown } from "./markdown";
import { openModelPicker } from "./model-picker";
import { loadCatalog } from "./models-dev";
import { anthropicProvider, closestEffort, effortKey, isEffort, type Effort, type Provider, type ProviderModel } from "./providers";
import { loadKeys } from "./secrets";
import { paint } from "./theme";
import { callLine, doneLine, ToolLog } from "./tool-log";
import { closeTranscript, openTranscript, say, transcriptOpen } from "./transcript";
import { welcomeLines } from "./welcome";
import { version } from "../package.json";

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

const dim = (t: string) => paint(t, "muted");
const err = (t: string) => paint(t, "err");
/** "label: value" with the value in the accent color. */
const info = (label: string, value: string) => `${dim(`${label}:`)} ${paint(value, "accent")}`;

const tools = new ToolLog();
/** Resolves when the Ctrl+O transcript closes; undefined while it is not open. */
let viewing: Promise<void> | undefined;
const showTranscript = () => (viewing ??= openTranscript(tools).finally(() => (viewing = undefined)));

/** Keys while a turn runs: Ctrl+O opens the transcript, Ctrl+C ends Zeta as before. */
let stopKeys: (() => void) | undefined;
const turnKeys = () =>
  listenKeys((key) => {
    if (transcriptOpen() || !key.ctrl) return;
    if (key.name === "o") void showTranscript();
    if (key.name === "c") {
      process.stdin.setRawMode(false);
      process.exit(130);
    }
  });

async function approve(r: ApprovalRequest): Promise<boolean> {
  // The prompt needs the normal screen and its own keys.
  closeTranscript();
  const inTurn = stopKeys !== undefined;
  stopKeys?.();
  const [head, ...rest] = approvalText(r).split("\n");
  console.log([paint(`⚠ ${head}`, "warn"), ...rest].join("\n"));
  const answer = await readLine(paint("allow? [y/N] ", "warn"));
  if (inTurn) stopKeys = turnKeys();
  return /^y(es)?$/i.test(answer?.trim() ?? "");
}

/** The assistant wrote text in this turn, so its final text is on screen already. */
let turnText = false;
/** The last call line on screen, to know when a result line must name its call. */
let lastCall: string | undefined;

const config = loadConfig();
const keys = loadKeys();
const registry = new ToolRegistry().register(globTool);
const policy = new PolicyEngine();
const engine = new AgentSdkEngine({
  registry,
  policy,
  outputs: new OutputStore(),
  approve,
  model: values.model ?? config.model,
  apiKey: keys.anthropic,
  onMessage: (msg) => {
    for (const e of tools.add(msg)) {
      if (e.kind === "text") {
        turnText = true;
        lastCall = undefined;
        say(renderMarkdown(e.text));
      } else if (e.kind === "call") {
        lastCall = e.call.id;
        say(callLine(e.call));
      } else {
        say(doneLine(e.call, e.call.id !== lastCall));
        lastCall = undefined;
      }
    }
  },
});

const newSession = (mode: Mode) => new Session(crypto.randomUUID(), mode, values.cwd);
let session = newSession(values.mode as Mode);
let totalUsd = 0;
const history: string[] = [];

// Only Anthropic for now; each new provider brings its own engine.
const providers: Provider[] = [anthropicProvider(engine, () => session.cwd, { key: keys.anthropic })];
let provider = providers.find((p) => p.id === config.provider) ?? providers[0]!;

// The model list loads on the first /model or /effort; the hints use it after that.
let models: ProviderModel[] = [];
async function loadModels(): Promise<ProviderModel[]> {
  const state = await provider.load().catch(() => undefined);
  if (state?.kind === "ready") models = state.models;
  return models;
}
let hintsLoading: Promise<unknown> | undefined;

const modelName = () => engine.model ?? "default";
const findModel = (list: ProviderModel[]) => list.find((m) => m.value === modelName() || m.id === modelName());

// Saved effort per model (config.efforts); a model without an entry runs at its default.
const efforts: Record<string, Effort> = Object.fromEntries(Object.entries(config.efforts ?? {}).filter(([, v]) => isEffort(v))) as Record<string, Effort>;
engine.effort = efforts[effortKey(provider.id, engine.model)];

function saveEffort(effort: Effort | undefined) {
  engine.effort = effort;
  const key = effortKey(provider.id, engine.model);
  if (effort) efforts[key] = effort;
  else delete efforts[key];
  saveConfig({ efforts });
}

function showModel() {
  console.log(info("model", `${provider.id} / ${modelName()}${engine.effort ? ` · effort ${engine.effort}` : ""}`));
}

/** "default" means no model option, so the provider picks. */
function setModel(value: string, providerId = provider.id) {
  provider = providers.find((p) => p.id === providerId) ?? provider;
  engine.model = value === "default" ? undefined : value;
  saveConfig({ provider: provider.id, model: engine.model });
}

/** The saved effort of the current model, moved to a level the model supports now. */
async function restoreEffort(): Promise<Effort | undefined> {
  const wanted = efforts[effortKey(provider.id, engine.model)];
  if (!wanted) return undefined;
  const m = findModel(await loadModels());
  if (!m) return wanted; // No model data (no key, or the load failed): keep the saved level.
  const effort = closestEffort(wanted, m.effort ?? []);
  if (effort !== wanted) console.log(dim(`${modelName()} does not support effort ${wanted}; using ${effort ?? "the model default"}`));
  return effort;
}

if (process.stdout.isTTY) {
  const lines = welcomeLines({
    version,
    provider: provider.id,
    model: engine.model,
    effort: engine.effort,
    mode: session.mode,
    cwd: session.cwd,
    columns: process.stdout.columns || 80,
  });
  console.log(lines.join("\n"));
} else {
  // Piped output: one plain line, no screen.
  console.log(`zeta ${version} · ${engine.name} · model ${provider.id}/${engine.model ?? "default"} · mode ${session.mode} · ${session.cwd}`);
}

while (true) {
  const line = await readLine(paint("❯ ", "accent"), {
    suggest: (b, c) => {
      if (/^\/(model|effort)\s/.test(b)) hintsLoading ??= loadModels();
      const levels = findModel(models)?.effort;
      return suggest(b, c, session.cwd, {
        model: models.map((m) => ({ value: m.value, detail: m.label })),
        effort: levels?.length ? ["default", ...levels] : [],
      });
    },
    history,
    onCtrlO: showTranscript,
  });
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
      console.log(err(`unknown command: /${cmd.name}`));
      continue;
    case "cost":
      console.log(`${dim("session cost:")} ${paint(`$${totalUsd.toFixed(4)}`, "price")}`);
      continue;
    case "new":
      session = newSession(session.mode);
      totalUsd = 0;
      tools.clear();
      console.log(info("session", "new"));
      continue;
    case "mode":
      if (cmd.error) console.log(err(cmd.error));
      else if (cmd.mode) session.mode = cmd.mode;
      console.log(info("mode", session.mode));
      continue;
    case "model": {
      if (cmd.model) {
        setModel(cmd.model);
        engine.effort = await restoreEffort();
        showModel();
        continue;
      }
      const choice = await openModelPicker({
        providers,
        current: { provider: provider.id, model: engine.model, effort: engine.effort },
        efforts,
        catalog: loadCatalog(),
      });
      if (choice) {
        setModel(choice.model, choice.provider);
        saveEffort(choice.effort);
      }
      showModel();
      hintsLoading = undefined;
      continue;
    }
    case "effort": {
      const m = findModel(await loadModels());
      const levels = m?.effort ?? [];
      const supported = levels.length ? `default, ${levels.join(", ")}` : undefined;
      if (cmd.effort === undefined) {
        console.log(info("effort", engine.effort ?? "default"));
        if (m) console.log(dim(supported ? `levels: ${supported}` : `${modelName()} has no effort levels`));
        continue;
      }
      if (cmd.effort === "default") saveEffort(undefined);
      else if (!isEffort(cmd.effort) || (m && !levels.includes(cmd.effort))) {
        console.log(err(supported ? `${modelName()} supports: ${supported}` : m ? `${modelName()} has no effort levels` : `unknown effort: ${cmd.effort}`));
        continue;
      } else saveEffort(cmd.effort);
      showModel();
      continue;
    }
    case "prompt": {
      const s = session;
      const { prompt, notes } = await attachMentions(cmd.text, s.cwd, (path) =>
        checkTool({ registry, policy, approve }, s, "Read", { file_path: path }),
      );
      notes.forEach((n) => console.log(dim(n)));
      turnText = false;
      lastCall = undefined;
      stopKeys = turnKeys();
      const r = await engine.runTurn(s, prompt);
      // An open transcript keeps the keys until the owner closes it.
      await viewing;
      stopKeys?.();
      stopKeys = undefined;
      totalUsd += r.costUsd;
      if (r.text && !turnText) console.log(renderMarkdown(r.text));
      console.log(paint(resultLine(r, totalUsd, s.guarded), r.status === "done" ? "muted" : "err"));
    }
  }
}

process.exit(0);
