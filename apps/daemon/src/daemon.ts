import { AgentSdkEngine } from "@zeta/claude-agent";
import {
  cleanMedia,
  compactRole,
  CONFIG_PATH,
  contextWindow,
  GATEWAY_PATH,
  loadCatalog,
  MEDIA_DIR,
  mediaDayDir,
  MEMORY_PATH,
  ownerTimeZone,
  SCHEDULER_PATH,
  savedRole,
  sessionLimits,
  turnMaxSteps,
  watchConfig,
  type Catalog,
  type CliConfig,
  type ConfigWatch,
} from "@zeta/config";
import {
  compactReply,
  contextLine,
  OutputStore,
  PolicyEngine,
  prepareInput,
  Session,
  systemTimeZone,
  ToolRegistry,
  ZetaEngine,
  type ApprovalRequest,
  type Completer,
  type Compactor,
  type Engine,
  type MediaSupport,
  type Mode,
  type PrepareDeps,
  type ToolSpec,
  type TurnResult,
  type UserInput,
  type ZetaEngineOptions,
} from "@zeta/core";
import { Approvals, Questions, SessionManager, SessionStore, TelegramAdapter, type Command, type InboundEvent } from "@zeta/gateway";
import { memoryBlock, MemoryStore, memoryTools, preferenceMap, reportLine, writeMemory } from "@zeta/memory";
import {
  EVENT_TYPE,
  FOLLOWUP_TYPE,
  HEARTBEAT_MINUTES,
  InterruptPolicy,
  jobLine,
  JobStore,
  MUTE_PREFIX,
  mutedTypes,
  Scheduler,
  schedulerTools,
  type HeartbeatSource,
  type ScheduledRun,
} from "@zeta/scheduler";
import { extractFrames, pdfText } from "@zeta/runner";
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
import { engineTools, globTool, guestTools, settingsTools } from "@zeta/tools";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The Zeta daemon (01, 06): Telegram channel, sessions, approvals, scheduler. The CLI runs on its own for now.

/** Built-in tools for allowed senders: no file or shell tools. */
const GUEST_TOOLS = ["WebSearch", "WebFetch"];

/** An engine of the daemon: AgentSdkEngine (Anthropic) or ZetaEngine (Alibaba, Netra). */
type DaemonEngine = Engine &
  Completer & {
    model: string | undefined;
    effort: string | undefined;
    timeZone: string | undefined;
  };

/** The engine of owner sessions and the engine of allowed senders, for one provider. */
interface EnginePair {
  owner: DaemonEngine;
  guest: DaemonEngine;
}

/** Settings that apply only after a restart: the channel and the trust lists (05) do not change while the daemon runs. */
const RESTART_KEYS = ["telegram"];

export interface DaemonOptions {
  config: CliConfig;
  keys: Record<string, string>;
  log: (line: string) => void;
  memoryPath?: string;
  gatewayPath?: string;
  schedulerPath?: string;
  /** The file to watch for changes. Undefined = ~/.zeta/config.json. */
  configPath?: string;
  /** Telegram polling stopped and does not come back: the daemon cannot get messages. */
  onFatal?: (error: unknown) => void;
  /** Stops the daemon so that its supervisor (systemd or `zeta daemon --supervise`) starts it again. Undefined = no supervisor: /restart is off. */
  restart?: () => void;
  /** Where /restart notes the chat for the "back" message. Undefined = ~/.zeta/restart.json. */
  restartNotePath?: string;
  /** Photos, videos and frames. Undefined = ~/.zeta/media. */
  mediaDir?: string;
  /** Context windows from models.dev. Undefined = loaded at start (cached 7 days). */
  catalog?: Catalog;
}

/** The provider default model, for the context window lookup. Undefined = not known: the lookup uses its default. */
const DEFAULT_MODELS: Record<string, string> = { [ALIBABA_ID]: ALIBABA_DEFAULT_MODEL, [NETRA_ID]: NETRA_DEFAULT_MODEL };

/** A "back" message goes only for a recent /restart, not for an old note. */
const RESTART_NOTE_MAX_MS = 10 * 60_000;

export class Daemon {
  readonly memory: MemoryStore;
  readonly store: SessionStore;
  readonly approvals: Approvals;
  readonly questions: Questions;
  readonly telegram: TelegramAdapter;
  readonly manager: SessionManager;
  readonly jobs: JobStore;
  readonly scheduler: Scheduler;
  private readonly cwd: string;
  /** Owner and guest engines by provider id. */
  private readonly engines: Record<string, EnginePair>;
  private memoryRuns: Promise<void> = Promise.resolve();
  /** The settings in use. telegram stays as it was at start until a restart. */
  private config: CliConfig;
  private watcher?: ConfigWatch;
  private catalog: Catalog;
  /** The Netra model list: media, effort, prices and context windows. */
  private readonly netraModels: NetraModels;
  /** The last smol/default pair that got the "smol window is smaller" warning. */
  private compactWarned?: string;

  constructor(private readonly o: DaemonOptions) {
    this.config = o.config;
    this.catalog = o.catalog ?? {};
    const tg = o.config.telegram;
    const token = o.keys.telegram;
    if (!tg?.owner) throw new Error('no Telegram owner: set "telegram": { "owner": <your user ID> } in ~/.zeta/config.json');
    if (!token) throw new Error('no Telegram bot token: set "telegram" in ~/.zeta/secrets/keys.json');
    const timeZone = ownerTimeZone(o.config);

    this.memory = new MemoryStore(o.memoryPath ?? MEMORY_PATH);
    this.memory.decay();
    this.store = new SessionStore(o.gatewayPath ?? GATEWAY_PATH);
    this.jobs = new JobStore(o.schedulerPath ?? SCHEDULER_PATH, undefined, timeZone);
    const mediaDir = o.mediaDir ?? MEDIA_DIR;
    this.telegram = new TelegramAdapter({ token, owner: tg.owner, allow: tg.allow, groups: tg.groups, mediaDir, log: o.log, onStopped: o.onFatal });
    // Approvals go to the chat or topic of the session.
    this.approvals = new Approvals((msg, req) => this.telegram.send(ownerChat(tg.owner, req.origin), msg));
    // Questions (example: frames of a video) go to the sender, in the chat of the message.
    this.questions = new Questions((conversationId, msg) => this.telegram.send(conversationId, msg));

    const { provider, model, effort } = savedRole(o.config, "default");
    const policy = new PolicyEngine();
    const ownerTools = () => [globTool, ...memoryTools(this.memory), ...schedulerTools(this.jobs), ...settingsTools(o.configPath ?? CONFIG_PATH), loadSkillTool()];
    const registry = (tools: ToolSpec[]) => tools.reduce((r, t) => r.register(t), new ToolRegistry());
    const dynamic = (_s: Session, userText: string) => {
      const block = memoryBlock(this.memory, userText);
      return block ? [block] : [];
    };
    // Allowed senders do not see the owner's memory or skills and cannot use file or shell tools.
    // Approvals of their sessions go to the owner's private chat, not to the guest's chat.
    const guestApprove = (req: ApprovalRequest) => this.approvals.request({ ...req, origin: undefined });

    // The saved model goes to the engines of the saved provider only.
    // The step limit is read at each turn: a config change applies without a restart.
    const maxSteps = () => turnMaxSteps(this.config);
    const sdk = { policy, approve: this.approvals.request, apiKey: o.keys.anthropic, timeZone, maxSteps, ...(provider in DEFAULT_MODELS ? {} : { model, effort }) };
    const anthropic: EnginePair = {
      owner: new AgentSdkEngine({ ...sdk, outputs: new OutputStore(), registry: registry(ownerTools()), dynamic, skills: skillsIndex }),
      guest: new AgentSdkEngine({ ...sdk, outputs: new OutputStore(), approve: guestApprove, registry: new ToolRegistry(), builtinTools: GUEST_TOOLS }),
    };
    const zeta = (
      id: string,
      api: OpenAiProvider,
      spec: Pick<ZetaEngineOptions, "defaultModel" | "accepts" | "efforts">,
      approve: ZetaEngineOptions["approve"],
      tools: (outputs: OutputStore) => ToolSpec[],
      owner: boolean,
    ) => {
      const outputs = new OutputStore();
      return new ZetaEngine({
        ...spec,
        provider: api,
        completer: api,
        ...(provider === id ? { model, effort } : {}),
        timeZone,
        policy,
        outputs,
        approve,
        registry: registry(tools(outputs)),
        ...(owner ? { dynamic, skills: skillsIndex } : {}),
        contextWindow: (m) => this.window(id, m),
        sessionLimits: () => sessionLimits(this.config),
        maxSteps,
        compactor: () => this.compactor(),
        onCompact: (s, e) => o.log(`${s.origin ?? s.id} compaction (${e.why}): ${"report" in e ? compactReply(e.report) : `failed: ${e.error}`}`),
      });
    };
    const pair = (id: string, api: OpenAiProvider, spec: Pick<ZetaEngineOptions, "defaultModel" | "accepts" | "efforts">): EnginePair => ({
      owner: zeta(id, api, spec, this.approvals.request, (outputs) => [...ownerTools(), ...engineTools(outputs)], true),
      guest: zeta(id, api, spec, guestApprove, () => guestTools(), false),
    });
    this.netraModels = new NetraModels({ apiKey: netraKey(() => o.keys[NETRA_ID]) });
    this.engines = {
      anthropic,
      [ALIBABA_ID]: pair(ALIBABA_ID, alibabaApi({ apiKey: alibabaKey(() => o.keys[ALIBABA_ID]) }), {
        defaultModel: ALIBABA_DEFAULT_MODEL,
        accepts: alibabaAccepts,
        efforts: alibabaEfforts,
      }),
      [NETRA_ID]: pair(NETRA_ID, netraApi({ apiKey: netraKey(() => o.keys[NETRA_ID]), models: this.netraModels }), {
        defaultModel: NETRA_DEFAULT_MODEL,
        accepts: this.netraModels.accepts,
        efforts: this.netraModels.efforts,
      }),
    };

    const cwd = (this.cwd = tg.cwd ?? homedir());
    this.manager = new SessionManager({
      adapters: [this.telegram],
      store: this.store,
      approvals: this.approvals,
      questions: this.questions,
      newSession: (e) => newSession(e, cwd, preferenceMap(this.memory)),
      prefs: () => preferenceMap(this.memory),
      prepare: async (e, s, input) => {
        const deps: PrepareDeps = {
          ask: (text) => this.questions.request({ conversationId: e.conversationId, senderId: e.sender.id, text }),
          frames: (video) => extractFrames(video, mediaDayDir(mediaDir)),
          pdfText,
        };
        return prepareTurn(s, input, this.engineFor(s).accepts, deps, o.log);
      },
      runTurn: (s, input, signal) => this.engineFor(s).runTurn(s, input, signal),
      afterTurn: (s, ownerText, r) => {
        if (s.trust === "owner") this.writeMemory(s, ownerText, r.text);
      },
      commands: ownerCommands(this.jobs, this.memory, o.restart ? (e) => this.restart(e) : undefined),
      compact: async (s) => {
        const engine = this.engineFor(s);
        if (!(engine instanceof ZetaEngine)) return "The Claude Agent SDK compacts this session by itself.";
        return compactReply(await engine.compact(s));
      },
      idleDue: (s) => {
        const engine = this.engineFor(s);
        return engine instanceof ZetaEngine && engine.idle(s);
      },
      status: (s) => {
        const engine = this.engineFor(s);
        const line = engine instanceof ZetaEngine && engine.contextWindow ? contextLine(s, engine.contextWindow) : undefined;
        return line ? [`Context: ${line}`] : [];
      },
      keepsMedia: (s) => this.engineFor(s).keepsMedia ?? false,
      log: o.log,
    });

    const sc = o.config.scheduler ?? {};
    const router = savedRole(o.config, "smol");
    this.scheduler = new Scheduler({
      store: this.jobs,
      policy: new InterruptPolicy(sc, timeZone),
      notify: (text, origin) => this.telegram.send(ownerChat(tg.owner, origin), { text, markdown: true }),
      runTurn: (run, signal) => this.runScheduled(run, signal),
      muted: () => mutedTypes(preferenceMap(this.memory)),
      // everyMinutes 0 = off; a config change can turn it on.
      // The router runs on the engine of the smol model's provider, read at each call: the config can change.
      heartbeat: {
        sources: [suggestionSource(this.memory)],
        completer: { complete: (req) => this.pairOf(savedRole(this.config, "smol").provider).owner.complete(req) },
        model: router.model,
        effort: router.effort,
        everyMinutes: sc.heartbeatMinutes ?? HEARTBEAT_MINUTES,
      },
      log: o.log,
    });
  }

  /** The context window of a model; undefined model = the provider default. */
  private window(provider: string, model: string | undefined): number {
    // models.dev does not have Netra: its own list gives the windows.
    const catalog = { ...this.catalog, [NETRA_ID]: this.netraModels.catalog() };
    return contextWindow({ overrides: this.config.contextWindows, catalog, provider, model: model ?? DEFAULT_MODELS[provider] ?? "default" });
  }

  /** The smol model, or the default model when the smol model's window is smaller (one log line per pair). */
  private compactor(): Compactor {
    const main = savedRole(this.config, "default");
    const smol = savedRole(this.config, "smol");
    const { role, fallback } = compactRole(main, smol, (p, m) => this.window(p, m));
    const pair = `${smol.provider}/${smol.model ?? "default"} < ${main.provider}/${main.model ?? "default"}`;
    if (fallback && this.compactWarned !== pair) {
      this.compactWarned = pair;
      this.o.log(`compaction: the context window of the smol model is smaller (${pair}); the default model compacts`);
    }
    return { completer: this.pairOf(role.provider).owner, model: role.model, effort: role.effort };
  }

  /** The engines of a provider. An unknown provider uses Anthropic. */
  private pairOf(provider: string): EnginePair {
    return this.engines[provider] ?? this.engines.anthropic!;
  }

  /** The engines of the default model. */
  private get main(): EnginePair {
    return this.pairOf(savedRole(this.config, "default").provider);
  }

  /** Owner sessions use the owner engine; allowed senders the guest engine. */
  private engineFor(s: Session): DaemonEngine {
    return s.trust === "owner" ? this.main.owner : this.main.guest;
  }

  async start() {
    const old = cleanMedia(this.o.mediaDir ?? MEDIA_DIR);
    if (old.length) this.o.log(`media: removed ${old.length} old day folders`);
    // A slow fetch does not stop the start: until it is done, windows use the default size.
    if (!this.o.catalog) void loadCatalog().then((c) => (this.catalog = c));
    // Effort, media and prices of Netra need its list; without a key Netra is not in use.
    if (netraKey(() => this.o.keys[NETRA_ID])()) void this.netraModels.load().catch((e) => this.o.log(`netra: ${e instanceof Error ? e.message : String(e)}`));
    await this.telegram.start(this.manager.handle);
    this.manager.startIdleChecks();
    const tg = this.config.telegram!;
    this.o.log(`telegram: polling · owner ${tg.owner} · ${tg.allow?.length ?? 0} allowed senders · ${tg.groups?.length ?? 0} groups`);
    this.scheduler.start();
    this.o.log(`scheduler: ${this.jobs.count()} jobs · time zone ${this.jobs.timeZone ?? `${systemTimeZone()} (system)`}`);
    this.watchConfig();
    await this.sayBack();
  }

  /** /restart: notes the chat, then the supervisor starts a new daemon, which says it is back there. */
  private restart(e: InboundEvent) {
    try {
      writeFileSync(this.restartNotePath, JSON.stringify({ conversationId: e.conversationId, at: new Date().toISOString() }));
    } catch (err) {
      this.o.log(`restart note: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.o.log("restart: the owner asked for it");
    this.o.restart!();
  }

  private async sayBack() {
    let note: { conversationId?: unknown; at?: unknown };
    try {
      note = JSON.parse(readFileSync(this.restartNotePath, "utf8"));
      rmSync(this.restartNotePath, { force: true });
    } catch {
      return; // No note: a normal start.
    }
    const age = Date.now() - new Date(String(note.at)).getTime();
    if (typeof note.conversationId !== "string" || !(age >= 0 && age < RESTART_NOTE_MAX_MS)) return;
    await this.telegram.send(note.conversationId, { text: "Zeta is back: the restart is done." }).catch((err) => this.o.log(`back message failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  private get restartNotePath() {
    return this.o.restartNotePath ?? join(homedir(), ".zeta", "restart.json");
  }

  async stop() {
    this.watcher?.close();
    await this.scheduler.stop();
    this.manager.stopAll();
    this.approvals.denyAll();
    this.questions.denyAll();
    await this.telegram.stop();
    await this.memoryRuns;
    this.store.close();
    this.jobs.close();
  }

  /**
   * Applies changed settings while the daemon runs. All values are checked first: a bad value
   * changes nothing. Returns the message for the owner, or undefined when nothing changed.
   */
  applyConfig(next: CliConfig): string | undefined {
    const changed = changedKeys(this.config, next);
    if (!changed.length) return undefined;
    let timeZone: string | undefined;
    let policy: InterruptPolicy;
    try {
      timeZone = ownerTimeZone(next);
      policy = new InterruptPolicy(next.scheduler ?? {}, timeZone);
    } catch (e) {
      return `config.json changed, but it has an error: ${e instanceof Error ? e.message : String(e)}. The old settings stay.`;
    }

    const lines: string[] = [];
    if (timeZone !== this.jobs.timeZone) {
      this.jobs.setTimeZone(timeZone);
      lines.push(`Time zone: ${timeZone ?? `${systemTimeZone()} (system)`}. Cron jobs have new next run times.`);
    }
    const main = savedRole(next, "default");
    for (const pair of Object.values(this.engines)) {
      for (const e of [pair.owner, pair.guest]) {
        e.timeZone = timeZone;
        // The saved model is a model of its provider: the engines of the other provider use their defaults.
        const own = pair === this.pairOf(main.provider);
        e.model = own ? main.model : undefined;
        e.effort = own ? main.effort : undefined;
      }
    }
    const router = savedRole(next, "smol");
    this.scheduler.configure({
      policy,
      heartbeat: { everyMinutes: next.scheduler?.heartbeatMinutes ?? HEARTBEAT_MINUTES, model: router.model, effort: router.effort },
    });
    this.config = { ...next, telegram: this.config.telegram };

    const live = changed.filter((k) => !RESTART_KEYS.includes(k));
    const restart = changed.filter((k) => RESTART_KEYS.includes(k));
    if (live.length) lines.unshift(`Settings changed and applied: ${live.join(", ")}.`);
    if (restart.length) lines.push(`Settings changed: ${restart.join(", ")}. Restart the daemon to apply them.`);
    return lines.join("\n");
  }

  private watchConfig() {
    try {
      this.watcher = watchConfig({
        path: this.o.configPath,
        onChange: (next) => this.tellOwner(this.applyConfig(next)),
        onError: (error) => this.tellOwner(`${error}. The old settings stay.`),
      });
    } catch (e) {
      this.o.log(`config watch: ${e instanceof Error ? e.message : String(e)}; changes need a restart`);
    }
  }

  private tellOwner(text: string | undefined) {
    if (!text) return;
    this.o.log(`config: ${text.replaceAll("\n", " ")}`);
    void this.telegram.send(String(this.config.telegram!.owner), { text }).catch((e) => this.o.log(`config notice failed: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** A scheduled turn runs for the owner in a background session (06). A cron job keeps its session between runs. */
  private async runScheduled(run: ScheduledRun, signal: AbortSignal): Promise<TurnResult> {
    const prefs = preferenceMap(this.memory);
    const s = (run.once ? undefined : this.store.load(run.key, prefs)) ?? new Session(crypto.randomUUID(), "background", this.cwd, prefs);
    if (run.guarded) s.guarded = true;
    s.origin = run.origin;
    try {
      return await this.main.owner.runTurn(s, { text: run.text }, signal);
    } finally {
      if (!run.once) this.store.save(run.key, s);
    }
  }

  /** Same rule as the CLI: off unless the owner turned it on (/memory auto on). One run at a time. */
  private writeMemory(s: Session, ownerText: string, replyText: string) {
    if (!this.config.memoryAuto) return;
    const { provider, model, effort } = savedRole(this.config, "smol");
    this.memoryRuns = this.memoryRuns.then(async () => {
      try {
        const r = await writeMemory(this.memory, this.pairOf(provider).owner, { ownerText, replyText, guarded: s.guarded, sessionId: s.id, model, effort });
        const prefs = preferenceMap(this.memory);
        for (const live of this.manager.sessions()) {
          if (live.trust !== "owner") continue;
          live.prefs.clear();
          for (const [k, v] of prefs) live.prefs.set(k, v);
        }
        const line = reportLine(r);
        if (line) this.o.log(`memory: ${line}`);
      } catch (e) {
        this.o.log(`memory writer: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }
}

/**
 * The Telegram conversation for a message to the owner: the chat or topic of origin (a Telegram
 * session key), else the owner's private chat. Its ID is the owner's user ID.
 */
export function ownerChat(owner: number, origin?: string): string {
  return origin?.startsWith("telegram:") ? origin.slice("telegram:".length) : String(owner);
}

/** Owner chats run in assistant mode. Allowed senders run in chat mode: the mode mask removes file and shell tools (02). */
/**
 * The input of a turn for the engine (prepareInput). Documents of allowed senders are external
 * content (05): their text is untrusted, and the session enters guarded mode.
 */
export async function prepareTurn(s: Session, input: UserInput, accepts: MediaSupport, deps: PrepareDeps, log: (line: string) => void): Promise<UserInput> {
  const r = await prepareInput(input, accepts, deps, { untrusted: s.trust !== "owner" });
  for (const n of r.notes) log(`media: ${n}`);
  if (r.untrusted) s.guarded = true;
  return r.input;
}

export function newSession(e: InboundEvent, cwd: string, prefs: Map<string, string>): Session {
  const owner = e.sender.trust === "owner";
  const mode: Mode = owner ? "assistant" : "chat";
  const s = new Session(crypto.randomUUID(), mode, cwd, owner ? prefs : new Map());
  s.trust = e.sender.trust;
  return s;
}

/** Owner commands for the schedule, muted notices and restart. restart undefined = no supervisor. */
export function ownerCommands(jobs: JobStore, memory: MemoryStore, restart?: (e: InboundEvent) => void): Command[] {
  return [
    {
      name: "/restart",
      help: "restart the daemon (needs the service: zeta service install)",
      run: () =>
        restart
          ? "Restarting. Turns that run now stop. I send a message when I am back."
          : "Zeta does not run as a service, so nothing would start it again. Install the service with `zeta service install` (Linux or Windows).",
      afterReply: (e) => restart?.(e),
    },
    {
      name: "/jobs",
      help: "list the scheduled tasks; /jobs rm <id> cancels one",
      run: (_e, args) => {
        const [sub, id] = args.split(/\s+/);
        if (sub === "rm") {
          if (!id) return "Usage: /jobs rm <id>";
          return jobs.remove(id) ? `Cancelled ${id}.` : `No scheduled task ${id}.`;
        }
        const list = jobs.list();
        return list.length ? ["Scheduled tasks:", ...list.map((j) => jobLine(j, jobs.timeZone))].join("\n") : "No scheduled tasks.";
      },
    },
    {
      name: "/mute",
      help: "stop the notices of an event type: /mute <type>",
      run: (_e, type) => {
        if (!EVENT_TYPE.test(type)) return "Usage: /mute <type>. The type is in each notice.";
        if (type === FOLLOWUP_TYPE) return "Follow-ups cannot be muted: a mute would stop all later follow-ups too. Cancel one with /jobs rm <id>.";
        memory.write({ subject: `${MUTE_PREFIX}${type}`, value: "Do not send notices of this event type: the owner said they are not useful.", source: "owner_said" });
        return `Muted ${type}. /unmute ${type} turns it on again.`;
      },
    },
    {
      name: "/unmute",
      help: "send the notices of an event type again: /unmute <type>",
      run: (_e, type) => {
        if (!EVENT_TYPE.test(type)) return "Usage: /unmute <type>";
        return memory.invalidate(`${MUTE_PREFIX}${type}`) ? `Unmuted ${type}.` : `${type} is not muted.`;
      },
    },
  ];
}

/** Heartbeat source: memory suggestions that wait for the owner's review (04). */
export function suggestionSource(memory: MemoryStore): HeartbeatSource {
  return {
    name: "memory",
    check: (since) =>
      memory
        .pending()
        .filter((s) => new Date(s.at) > since)
        .map((s) => ({ source: "memory", type: "memory_suggestion", line: `Memory suggestion waits for review: ${s.subject} = ${s.value} (now: ${memory.get(s.subject)?.value ?? "none"})` })),
  };
}

/** Top-level keys whose values differ. */
export function changedKeys(a: CliConfig, b: CliConfig): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  return [...keys].filter((k) => JSON.stringify(ra[k]) !== JSON.stringify(rb[k])).sort();
}
