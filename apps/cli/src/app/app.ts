import { AgentSdkEngine } from "@zeta/claude-agent";
import { OutputStore, PolicyEngine, Session, systemTimeZone, ToolRegistry, type Mode } from "@zeta/core";
import { memoryBlock, MemoryStore, memoryTools, preferenceMap, reportLine, writeMemory } from "@zeta/memory";
import { globTool, settingsTools } from "@zeta/tools";
import { loadConfig, loadKeys, MEMORY_PATH, ownerTimeZone, saveConfig, watchConfig, type CliConfig, type ConfigWatch } from "@zeta/config";
import { suggest } from "../input/complete";
import { anthropicProvider } from "../providers/providers";
import { renderMarkdown } from "../ui/markdown";
import { callLine, doneLine, ToolLog } from "../views/tool-log";
import { Inbox } from "./inbox";
import { ModelState } from "./model-state";
import { err, info, Screen } from "./screen";

export interface AppOptions {
  mode: Mode;
  model?: string;
  cwd: string;
}

/** The state of one CLI run: the engine, the session and what the screen shows. */
export class App {
  readonly tools = new ToolLog();
  readonly screen = new Screen(this.tools);
  readonly memory = new MemoryStore(MEMORY_PATH);
  readonly registry = [globTool, ...memoryTools(this.memory), ...settingsTools()].reduce((r, t) => r.register(t), new ToolRegistry());
  readonly policy = new PolicyEngine();
  readonly engine: AgentSdkEngine;
  readonly inbox: Inbox;
  readonly models: ModelState;
  session: Session;
  totalUsd = 0;
  readonly history: string[] = [];
  /** The assistant wrote text in this turn, so its final text is on screen already. */
  turnText = false;
  /** The last call line on screen, to know when a result line must name its call. */
  lastCall: string | undefined;
  /** Text typed while the agent worked and not sent; it comes back in the next prompt. */
  draft = "";
  /** The memory writer runs after each turn. */
  memoryAuto: boolean;
  private memoryRuns: Promise<void> = Promise.resolve();
  private readonly cwd: string;
  private watcher?: ConfigWatch;

  constructor(opts: AppOptions) {
    const config = loadConfig();
    const keys = loadKeys();
    this.cwd = opts.cwd;
    this.memoryAuto = config.memoryAuto ?? false;
    this.memory.decay();
    this.inbox = new Inbox(this.screen, config.steer ?? true);
    let timeZone: string | undefined;
    try {
      timeZone = ownerTimeZone(config);
    } catch (e) {
      this.screen.show(err(`${e instanceof Error ? e.message : String(e)}; the system time zone is used`));
    }
    this.engine = new AgentSdkEngine({
      timeZone,
      registry: this.registry,
      policy: this.policy,
      outputs: new OutputStore(),
      approve: this.screen.approve,
      model: opts.model ?? config.model,
      apiKey: keys.anthropic,
      steer: this.inbox.takeSteer,
      dynamic: (_s, userText) => {
        const block = memoryBlock(this.memory, userText);
        return block ? [block] : [];
      },
      onMessage: (msg) => {
        for (const e of this.tools.add(msg)) {
          if (e.kind === "text") {
            this.turnText = true;
            this.lastCall = undefined;
            this.screen.show(renderMarkdown(e.text));
          } else if (e.kind === "call") {
            this.lastCall = e.call.id;
            this.screen.show(callLine(e.call));
          } else {
            this.screen.show(doneLine(e.call, e.call.id !== this.lastCall));
            this.lastCall = undefined;
          }
        }
      },
    });
    this.session = this.newSession(opts.mode);
    // Only Anthropic for now; each new provider brings its own engine.
    const providers = [anthropicProvider(this.engine, () => this.session.cwd, { key: keys.anthropic })];
    this.models = new ModelState(this.engine, providers, config);
  }

  newSession(mode: Mode) {
    return new Session(crypto.randomUUID(), mode, this.cwd, preferenceMap(this.memory));
  }

  /**
   * After a turn: the memory writer runs in the background with the smol model, one run at a time.
   * Off unless the owner turns it on (/memory auto on): each run is one model call.
   */
  writeMemory(ownerText: string, replyText: string) {
    if (!this.memoryAuto) return;
    const s = this.session;
    const { model, effort } = this.models.role("smol");
    this.memoryRuns = this.memoryRuns.then(async () => {
      try {
        const r = await writeMemory(this.memory, this.engine, { ownerText, replyText, guarded: s.guarded, sessionId: s.id, model, effort });
        this.totalUsd += r.costUsd;
        this.refreshPrefs();
        const line = reportLine(r);
        if (line) this.screen.show(info("memory", line));
      } catch (e) {
        this.screen.show(err(`memory writer: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
  }

  setMemoryAuto(on: boolean) {
    this.memoryAuto = on;
    saveConfig({ memoryAuto: on });
  }

  /** Applies changes of config.json while the CLI runs (settings_set, the daemon, an editor). */
  watchConfig() {
    try {
      this.watcher = watchConfig({
        onChange: (next) => {
          for (const line of this.applyConfig(next)) this.screen.show(line);
        },
        onError: (error) => this.screen.show(err(`${error}; the old settings stay`)),
      });
    } catch (e) {
      this.screen.show(err(`config watch: ${e instanceof Error ? e.message : String(e)}; a change of config.json needs a restart`));
    }
  }

  closeConfigWatch() {
    this.watcher?.close();
  }

  /**
   * The settings the CLI takes from the file: time zone and memory writer. Model, effort and steer
   * do not come from the file: /model and /steer own them in this CLI, and another CLI must not change them.
   * Returns the lines to show.
   */
  applyConfig(next: CliConfig): string[] {
    let timeZone: string | undefined;
    try {
      timeZone = ownerTimeZone(next);
    } catch (e) {
      return [err(`config.json: ${e instanceof Error ? e.message : String(e)}; the old time zone stays`)];
    }
    const lines: string[] = [];
    if (timeZone !== this.engine.timeZone) {
      this.engine.timeZone = timeZone;
      lines.push(info("config", `time zone ${timeZone ?? `${systemTimeZone()} (system)`}`));
    }
    const auto = next.memoryAuto ?? false;
    if (auto !== this.memoryAuto) {
      this.memoryAuto = auto;
      lines.push(info("config", `memory writer ${auto ? "on" : "off"}`));
    }
    return lines;
  }

  /** After memory changes (the owner or the writer), so preference binding uses the new values in this session. */
  refreshPrefs() {
    const prefs = preferenceMap(this.memory);
    this.session.prefs.clear();
    for (const [k, v] of prefs) this.session.prefs.set(k, v);
  }

  hints = (b: string, c: number) => {
    if (/^\/(model|effort)\s/.test(b)) this.models.loadForHints();
    const levels = this.models.find(this.models.models)?.effort;
    return suggest(b, c, this.session.cwd, {
      model: this.models.models.map((m) => ({ value: m.value, detail: m.label })),
      effort: levels?.length ? ["default", ...levels] : [],
    });
  };

  remember = (line: string) => {
    if (line.trim() && this.history.at(-1) !== line) this.history.push(line);
  };
}
