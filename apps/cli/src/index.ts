#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { AgentSdkEngine, checkTool } from "@zeta/claude-agent";
import { OutputStore, PolicyEngine, Session, ToolRegistry, type ApprovalRequest, type Mode } from "@zeta/core";
import { globTool } from "@zeta/tools";
import { attachMentions } from "./attach";
import { HELP, suggest } from "./complete";
import { loadConfig, saveConfig } from "./config";
import { liveInput, readLine, type LiveInput } from "./editor";
import { approvalText, MODES, parseCommand, resultLine } from "./format";
import { renderMarkdown } from "./markdown";
import { openModelPicker } from "./model-picker";
import { loadCatalog } from "./models-dev";
import { anthropicProvider, closestEffort, effortKey, isEffort, type Effort, type Provider, type ProviderModel } from "./providers";
import { loadKeys } from "./secrets";
import { syncTerminalOutput } from "./term";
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

syncTerminalOutput();

const tools = new ToolLog();

/** The input line while a turn runs; undefined between turns. */
let live: LiveInput | undefined;
/** Prints above the input line while a turn runs. */
const show = (text: string) => (transcriptOpen() || !live ? say(text) : live.print(text));

/** Resolves when the Ctrl+O transcript closes; undefined while it is not open. */
let viewing: Promise<void> | undefined;
const showTranscript = () => {
  if (viewing) return viewing;
  // The transcript reads the keys itself; the input line comes back when it closes.
  const input = live;
  input?.pause();
  return (viewing = openTranscript(tools).finally(() => {
    viewing = undefined;
    input?.resume();
  }));
};

async function approve(r: ApprovalRequest): Promise<boolean> {
  // The prompt needs the normal screen and its own keys.
  closeTranscript();
  const input = live;
  input?.pause();
  const [head, ...rest] = approvalText(r).split("\n");
  console.log([paint(`⚠ ${head}`, "warn"), ...rest].join("\n"));
  const answer = await readLine(paint("allow? [y/N] ", "warn"));
  input?.resume();
  return /^y(es)?$/i.test(answer?.trim() ?? "");
}

const config = loadConfig();

// Messages typed while the agent works. Steer: in after the next tool call. Queue: after the agent stops.
let steerOn = config.steer ?? true;
/** Steer messages that the engine has not taken yet. What is left when the turn ends runs next. */
const steered: string[] = [];
/** Lines that run after the turn, in order, as if the owner typed them. */
const queued: string[] = [];

function inputStatus(): string {
  const parts = [steerOn ? "steer on · Enter steers" : "steer off · Enter queues"];
  if (steered.length) parts.push(`${steered.length} steer waiting`);
  if (queued.length) parts.push(`${queued.length} queued`);
  return parts.join(" · ");
}
const updateStatus = () => live?.setStatus(inputStatus());

function takeSteer(): string[] {
  const texts = steered.splice(0);
  if (texts.length) {
    show(dim(`↳ steer sent to the agent (${texts.length})`));
    updateStatus();
  }
  return texts;
}

function setSteer(on: boolean | undefined, error?: string) {
  if (error) show(err(error));
  else if (on !== undefined) {
    steerOn = on;
    saveConfig({ steer: on });
  }
  show(info("steer", steerOn ? "on" : "off"));
  updateStatus();
}

function queueCommand(text: string | undefined) {
  if (text === "clear") {
    queued.length = 0;
    show(info("queue", "empty"));
  } else if (text) {
    queued.push(text);
    show(dim(`↳ queued: ${text}`));
  } else if (!queued.length) show(info("queue", "empty"));
  else show([dim("queue:"), ...queued.map((q, i) => `  ${dim(`${i + 1}.`)} ${q}`)].join("\n"));
  updateStatus();
}

/** The assistant wrote text in this turn, so its final text is on screen already. */
let turnText = false;
/** The last call line on screen, to know when a result line must name its call. */
let lastCall: string | undefined;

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
  steer: takeSteer,
  onMessage: (msg) => {
    for (const e of tools.add(msg)) {
      if (e.kind === "text") {
        turnText = true;
        lastCall = undefined;
        show(renderMarkdown(e.text));
      } else if (e.kind === "call") {
        lastCall = e.call.id;
        show(callLine(e.call));
      } else {
        show(doneLine(e.call, e.call.id !== lastCall));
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

const PROMPT = paint("❯ ", "accent");

const hints = (b: string, c: number) => {
  if (/^\/(model|effort)\s/.test(b)) hintsLoading ??= loadModels();
  const levels = findModel(models)?.effort;
  return suggest(b, c, session.cwd, {
    model: models.map((m) => ({ value: m.value, detail: m.label })),
    effort: levels?.length ? ["default", ...levels] : [],
  });
};

const remember = (line: string) => {
  if (line.trim() && history.at(-1) !== line) history.push(line);
};

/** A line the owner sends while the agent works. */
function duringTurn(line: string) {
  remember(line);
  const cmd = parseCommand(line);
  switch (cmd.kind) {
    case "empty":
      return;
    case "exit":
      live?.close();
      process.exit(0);
    case "prompt":
      if (steerOn) {
        steered.push(cmd.text);
        show(dim(`↳ steer: ${cmd.text}`));
        updateStatus();
      } else queueCommand(cmd.text);
      return;
    case "queue":
      return queueCommand(cmd.text);
    case "steer":
      return setSteer(cmd.on, cmd.error);
    case "help":
      return show(HELP);
    case "cost":
      return show(`${dim("session cost:")} ${paint(`$${totalUsd.toFixed(4)}`, "price")}`);
    case "unknown":
      return show(err(`unknown command: /${cmd.name}`));
    default:
      show(err(`/${cmd.kind} waits until the agent stops. Use /queue /${cmd.kind} to run it then.`));
  }
}

/** The next line that runs without the owner: steer messages the agent did not take, then the queue. */
function nextAuto(): { line: string; from: string } | undefined {
  if (steered.length) return { line: steered.splice(0).join("\n\n"), from: "steer" };
  const line = queued.shift();
  return line === undefined ? undefined : { line, from: "queued" };
}

/** Text typed while the agent worked and not sent; it comes back in the next prompt. */
let draft = "";

while (true) {
  let line: string | null;
  const auto = nextAuto();
  if (auto) {
    line = auto.line;
    console.log(`${PROMPT}${line} ${dim(`(${auto.from})`)}`);
  } else {
    line = await readLine(PROMPT, { suggest: hints, history, initial: draft, onCtrlO: showTranscript });
    draft = "";
    if (line === null) break;
    remember(line);
  }

  const cmd = parseCommand(line);
  if (cmd.kind === "exit") break;
  switch (cmd.kind) {
    case "empty":
      continue;
    case "queue":
      // Nothing runs now, so a queued line runs at once.
      queueCommand(cmd.text);
      continue;
    case "steer":
      setSteer(cmd.on, cmd.error);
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
      live = liveInput(PROMPT, {
        suggest: hints,
        history,
        onSubmit: duringTurn,
        onEof: () => {
          live?.close();
          process.exit(130);
        },
        onKey: (key) => {
          if (!(key.ctrl && key.name === "o")) return false;
          void showTranscript();
          return true;
        },
      });
      updateStatus();
      const r = await engine.runTurn(s, prompt);
      // An open transcript keeps the keys until the owner closes it.
      await viewing;
      draft = live.close();
      live = undefined;
      totalUsd += r.costUsd;
      if (r.text && !turnText) console.log(renderMarkdown(r.text));
      console.log(paint(resultLine(r, totalUsd, s.guarded), r.status === "done" ? "muted" : "err"));
    }
  }
}

process.exit(0);
