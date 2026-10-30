import { AgentSdkEngine } from "@zeta/claude-agent";
import { compactReply, OutputStore, PolicyEngine, Session, systemTimeZone, ToolRegistry, ZetaEngine, type Compactor, type Mode, type ZetaEngineOptions } from "@zeta/core";
import { memoryBlock, MemoryStore, memoryTools, preferenceMap, reportLine, writeMemory } from "@zeta/memory";
import {
  ALIBABA_DEFAULT_MODEL,
  ALIBABA_ID,
  alibabaAccepts,
  alibabaEfforts,
  alibabaKey,
  alibabaProvider as alibabaApi,
  NETRA_DEFAULT_MODEL,
  NETRA_ID,
  netraKey,
  NetraModels,
  netraProvider as netraApi,
  type OpenAiProvider,
} from "@zeta/openai";
import { loadSkillTool, skillsIndex } from "@zeta/skills";
import { engineTools, globTool, settingsTools } from "@zeta/tools";
import {
  compactRole,
  contextWindow,
  loadCatalog,
  loadConfig,
  loadKeys,
  MEMORY_PATH,
  ownerTimeZone,
  saveConfig,
  sessionLimits,
  turnMaxSteps,
  watchConfig,
  type Catalog,
  type CliConfig,
  type ConfigWatch,
} from "@zeta/config";
import { suggest } from "../input/complete";
import { alibabaProvider, anthropicProvider, netraProvider } from "../providers/providers";
import { renderMarkdown } from "../ui/markdown";
import { callLine, doneLine, ToolLog, type LogEvent } from "../views/tool-log";
import { Inbox } from "./inbox";
import { ModelState, type CliEngine } from "./model-state";
import { err, info, Screen } from "./screen";

/** The default model of a Zeta engine provider, for the context window lookup. */
const DEFAULT_MODELS: Record<string, string> = { [ALIBABA_ID]: ALIBABA_DEFAULT_MODEL, [NETRA_ID]: NETRA_DEFAULT_MODEL };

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
  readonly registry = [globTool, ...memoryTools(this.memory), ...settingsTools(), loadSkillTool()].reduce((r, t) => r.register(t), new ToolRegistry());
  readonly policy = new PolicyEngine();
  /** Anthropic: the Agent SDK runs Read, Bash and the other built-in tools itself. */
  readonly sdk: AgentSdkEngine;
  /** Alibaba and Netra, by provider id: the Zeta loop, with Zeta's own file, shell and web tools. */
  readonly zeta: Record<string, ZetaEngine>;
  /** The Netra model list: media, effort, prices and context windows. */
  readonly netraModels: NetraModels;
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
  /** Context windows from models.dev; empty until the load is done. */
  private catalog: Catalog = {};
  /** The settings of config.json that apply while the CLI runs: compaction limits, window values and the step limit. */
  private sessionConfig: Pick<CliConfig, "session" | "contextWindows" | "limits">;
  /** The last smol/default pair that got the "smol window is smaller" note. */
  private compactWarned?: string;

  constructor(opts: AppOptions) {
    const config = loadConfig();
    const keys = loadKeys();
    this.cwd = opts.cwd;
    this.sessionConfig = { session: config.session, contextWindows: config.contextWindows, limits: config.limits };
    void loadCatalog().then((c) => (this.catalog = c));
    this.memoryAuto = config.memoryAuto ?? false;
    this.memory.decay();
    this.inbox = new Inbox(this.screen, config.steer ?? true);
    let timeZone: string | undefined;
    try {
      timeZone = ownerTimeZone(config);
    } catch (e) {
      this.screen.show(err(`${e instanceof Error ? e.message : String(e)}; the system time zone is used`));
    }
    const dynamic = (_s: Session, userText: string) => {
      const block = memoryBlock(this.memory, userText);
      return block ? [block] : [];
    };
    const show = (events: LogEvent[]) => {
      for (const e of events) {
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
    };
    // The model from the command line or the config goes to the engine of the saved provider only.
    const providerId = config.provider ?? "anthropic";
    const model = opts.model ?? config.model;
    this.sdk = new AgentSdkEngine({
      timeZone,
      registry: this.registry,
      policy: this.policy,
      outputs: new OutputStore(),
      approve: this.screen.approve,
      model: providerId === "anthropic" ? model : undefined,
      apiKey: keys.anthropic,
      maxSteps: () => turnMaxSteps(this.sessionConfig),
      steer: this.inbox.takeSteer,
      dynamic,
      skills: skillsIndex,
      onMessage: (msg) => show(this.tools.add(msg)),
    });
    const alibabaKeyBox: { value?: string } = { value: keys[ALIBABA_ID] };
    const alibaba = alibabaApi({ apiKey: alibabaKey(() => alibabaKeyBox.value) });
    const netraKeyBox: { value?: string } = { value: keys[NETRA_ID] };
    this.netraModels = new NetraModels({ apiKey: netraKey(() => netraKeyBox.value) });
    // Effort, media and prices need the list; without a key Netra is not in use.
    if (netraKey(() => netraKeyBox.value)()) void this.netraModels.load().catch(() => {});
    const netra = netraApi({ apiKey: netraKey(() => netraKeyBox.value), models: this.netraModels });
    const zeta = (id: string, api: OpenAiProvider, o: Pick<ZetaEngineOptions, "defaultModel" | "accepts" | "efforts">) => {
      const outputs = new OutputStore();
      return new ZetaEngine({
        ...o,
        provider: api,
        completer: api,
        model: providerId === id ? model : undefined,
        timeZone,
        // Both engines have Glob, memory, settings and skills; the Agent SDK has its own Read, Bash and the others.
        registry: [globTool, ...memoryTools(this.memory), ...settingsTools(), loadSkillTool(), ...engineTools(outputs)].reduce((r, t) => r.register(t), new ToolRegistry()),
        policy: this.policy,
        outputs,
        approve: this.screen.approve,
        steer: this.inbox.takeSteer,
        dynamic,
        skills: skillsIndex,
        onEvent: (e) => show(this.tools.record(e)),
        contextWindow: (m) => this.window(id, m),
        sessionLimits: () => sessionLimits(this.sessionConfig),
        maxSteps: () => turnMaxSteps(this.sessionConfig),
        compactor: () => this.compactor(),
        onCompact: (_s, e) => this.screen.show("report" in e ? info("session", `${e.why}: ${compactReply(e.report)}`) : err(`compaction (${e.why}) failed: ${e.error}`)),
      });
    };
    this.zeta = {
      [ALIBABA_ID]: zeta(ALIBABA_ID, alibaba, { defaultModel: ALIBABA_DEFAULT_MODEL, accepts: alibabaAccepts, efforts: alibabaEfforts }),
      [NETRA_ID]: zeta(NETRA_ID, netra, { defaultModel: NETRA_DEFAULT_MODEL, accepts: this.netraModels.accepts, efforts: this.netraModels.efforts }),
    };
    this.session = this.newSession(opts.mode);
    const providers = [
      anthropicProvider(this.sdk, () => this.session.cwd, { key: keys.anthropic }),
      alibabaProvider({ key: alibabaKeyBox, checkKey: (k) => alibaba.checkKey(k) }),
      netraProvider({ key: netraKeyBox, models: this.netraModels, checkKey: (k) => netra.checkKey(k) }),
    ];
    this.models = new ModelState(this.engineOf, providers, config, () => {
      this.session = this.newSession(this.session.mode);
      this.screen.show(info("session", "new session: the provider changed"));
    });
  }

  engineOf = (providerId: string): CliEngine => this.zeta[providerId] ?? this.sdk;

  /** The models.dev catalog with the Netra list in it (models.dev does not have Netra). */
  withNetra(catalog: Catalog): Catalog {
    return { ...catalog, [NETRA_ID]: this.netraModels.catalog() };
  }

  /** The context window of a model; undefined model = the provider default. */
  window(provider: string, model: string | undefined): number {
    const id = model ?? DEFAULT_MODELS[provider] ?? "default";
    return contextWindow({ overrides: this.sessionConfig.contextWindows, catalog: this.withNetra(this.catalog), provider, model: id });
  }

  /** The smol model, or the default model when the smol model's window is smaller (one note per pair). */
  private compactor(): Compactor {
    const main = this.models.role("default");
    const smol = this.models.role("smol");
    const { role, fallback } = compactRole(main, smol, (p, m) => this.window(p, m));
    const pair = `${smol.provider}/${smol.model ?? "default"} < ${main.provider}/${main.model ?? "default"}`;
    if (fallback && this.compactWarned !== pair) {
      this.compactWarned = pair;
      this.screen.show(info("session", `the smol model has a smaller context window (${pair}): the default model compacts`));
    }
    return { completer: this.engineOf(role.provider), model: role.model, effort: role.effort };
  }

  /** The engine of the default model. */
  get engine(): CliEngine {
    return this.models.engine;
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
    const { provider, model, effort } = this.models.role("smol");
    this.memoryRuns = this.memoryRuns.then(async () => {
      try {
        const r = await writeMemory(this.memory, this.engineOf(provider), { ownerText, replyText, guarded: s.guarded, sessionId: s.id, model, effort });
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
   * The settings the CLI takes from the file: time zone, memory writer, compaction limits, context
   * windows and the step limit. Model, effort and steer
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
    if (timeZone !== this.sdk.timeZone) {
      this.sdk.timeZone = timeZone;
      for (const e of Object.values(this.zeta)) e.timeZone = timeZone;
      lines.push(info("config", `time zone ${timeZone ?? `${systemTimeZone()} (system)`}`));
    }
    const auto = next.memoryAuto ?? false;
    if (auto !== this.memoryAuto) {
      this.memoryAuto = auto;
      lines.push(info("config", `memory writer ${auto ? "on" : "off"}`));
    }
    const before = sessionLimits(this.sessionConfig);
    const stepsBefore = turnMaxSteps(this.sessionConfig);
    this.sessionConfig = { session: next.session, contextWindows: next.contextWindows, limits: next.limits };
    const after = sessionLimits(this.sessionConfig);
    if (before.compactPercent !== after.compactPercent || before.idleHours !== after.idleHours) {
      lines.push(info("config", `compaction at ${after.compactPercent}% of the context window · idle ${after.idleHours ? `${after.idleHours} h` : "off"}`));
    }
    const steps = turnMaxSteps(this.sessionConfig);
    if (steps !== stepsBefore) lines.push(info("config", `${steps} steps per turn`));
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
