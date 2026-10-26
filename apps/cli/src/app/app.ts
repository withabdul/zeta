import { AgentSdkEngine } from "@zeta/claude-agent";
import { OutputStore, PolicyEngine, Session, ToolRegistry, type Mode } from "@zeta/core";
import { MemoryStore, memoryTools, preferenceMap, profileBlock } from "@zeta/memory";
import { globTool } from "@zeta/tools";
import { loadConfig, MEMORY_PATH } from "../config/config";
import { loadKeys } from "../config/secrets";
import { suggest } from "../input/complete";
import { anthropicProvider } from "../providers/providers";
import { renderMarkdown } from "../ui/markdown";
import { callLine, doneLine, ToolLog } from "../views/tool-log";
import { Inbox } from "./inbox";
import { ModelState } from "./model-state";
import { Screen } from "./screen";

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
  readonly registry = [globTool, ...memoryTools(this.memory)].reduce((r, t) => r.register(t), new ToolRegistry());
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
  private readonly cwd: string;

  constructor(opts: AppOptions) {
    const config = loadConfig();
    const keys = loadKeys();
    this.cwd = opts.cwd;
    this.inbox = new Inbox(this.screen, config.steer ?? true);
    this.engine = new AgentSdkEngine({
      registry: this.registry,
      policy: this.policy,
      outputs: new OutputStore(),
      approve: this.screen.approve,
      model: opts.model ?? config.model,
      apiKey: keys.anthropic,
      steer: this.inbox.takeSteer,
      dynamic: () => {
        const block = profileBlock(this.memory);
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

  /** After the owner changes memory, so preference binding uses the new values in this session. */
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
