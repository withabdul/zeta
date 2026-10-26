import { AgentSdkEngine } from "@zeta/claude-agent";
import { GATEWAY_PATH, MEMORY_PATH, savedRole, type CliConfig } from "@zeta/config";
import { OutputStore, PolicyEngine, Session, ToolRegistry, type Mode } from "@zeta/core";
import { Approvals, SessionManager, SessionStore, TelegramAdapter, type InboundEvent } from "@zeta/gateway";
import { memoryBlock, MemoryStore, memoryTools, preferenceMap, reportLine, writeMemory } from "@zeta/memory";
import { globTool } from "@zeta/tools";
import { homedir } from "node:os";

// The Zeta daemon (01, 06): Telegram channel, sessions, approvals. The CLI runs on its own for now.

/** Built-in tools for allowed senders: no file or shell tools. */
const GUEST_TOOLS = ["WebSearch", "WebFetch"];

export interface DaemonOptions {
  config: CliConfig;
  keys: Record<string, string>;
  log: (line: string) => void;
  memoryPath?: string;
  gatewayPath?: string;
}

export class Daemon {
  readonly memory: MemoryStore;
  readonly store: SessionStore;
  readonly approvals: Approvals;
  readonly telegram: TelegramAdapter;
  readonly manager: SessionManager;
  private readonly owner: AgentSdkEngine;
  private readonly guest: AgentSdkEngine;
  private memoryRuns: Promise<void> = Promise.resolve();

  constructor(private readonly o: DaemonOptions) {
    const tg = o.config.telegram;
    const token = o.keys.telegram;
    if (!tg?.owner) throw new Error('no Telegram owner: set "telegram": { "owner": <your user ID> } in ~/.zeta/config.json');
    if (!token) throw new Error('no Telegram bot token: set "telegram" in ~/.zeta/secrets/keys.json');

    this.memory = new MemoryStore(o.memoryPath ?? MEMORY_PATH);
    this.memory.decay();
    this.store = new SessionStore(o.gatewayPath ?? GATEWAY_PATH);
    this.telegram = new TelegramAdapter({ token, owner: tg.owner, allow: tg.allow, log: o.log });
    // Approvals go to the owner's private chat; its ID is the owner's user ID.
    this.approvals = new Approvals((msg) => this.telegram.send(String(tg.owner), msg));

    const { model, effort } = savedRole(o.config, "default");
    const common = {
      policy: new PolicyEngine(),
      outputs: new OutputStore(),
      approve: this.approvals.request,
      model,
      effort,
      apiKey: o.keys.anthropic,
    };
    this.owner = new AgentSdkEngine({
      ...common,
      registry: [globTool, ...memoryTools(this.memory)].reduce((r, t) => r.register(t), new ToolRegistry()),
      dynamic: (_s, userText) => {
        const block = memoryBlock(this.memory, userText);
        return block ? [block] : [];
      },
    });
    // Allowed senders do not see the owner's memory and cannot use file or shell tools.
    this.guest = new AgentSdkEngine({ ...common, registry: new ToolRegistry(), builtinTools: GUEST_TOOLS });

    const cwd = tg.cwd ?? homedir();
    this.manager = new SessionManager({
      adapters: [this.telegram],
      store: this.store,
      approvals: this.approvals,
      newSession: (e) => newSession(e, cwd, preferenceMap(this.memory)),
      prefs: () => preferenceMap(this.memory),
      runTurn: (s, text, signal) => (s.trust === "owner" ? this.owner : this.guest).runTurn(s, text, signal),
      afterTurn: (s, ownerText, r) => {
        if (s.trust === "owner") this.writeMemory(s, ownerText, r.text);
      },
      log: o.log,
    });
  }

  async start() {
    await this.telegram.start(this.manager.handle);
    this.o.log(`telegram: polling · owner ${this.o.config.telegram!.owner} · ${this.o.config.telegram!.allow?.length ?? 0} allowed senders`);
  }

  async stop() {
    this.manager.stopAll();
    this.approvals.denyAll();
    await this.telegram.stop();
    await this.memoryRuns;
    this.store.close();
  }

  /** Same rule as the CLI: off unless the owner turned it on (/memory auto on). One run at a time. */
  private writeMemory(s: Session, ownerText: string, replyText: string) {
    if (!this.o.config.memoryAuto) return;
    const { model, effort } = savedRole(this.o.config, "smol");
    this.memoryRuns = this.memoryRuns.then(async () => {
      try {
        const r = await writeMemory(this.memory, this.owner, { ownerText, replyText, guarded: s.guarded, sessionId: s.id, model, effort });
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

/** Owner chats run in assistant mode. Allowed senders run in chat mode: the mode mask removes file and shell tools (02). */
export function newSession(e: InboundEvent, cwd: string, prefs: Map<string, string>): Session {
  const owner = e.sender.trust === "owner";
  const mode: Mode = owner ? "assistant" : "chat";
  const s = new Session(crypto.randomUUID(), mode, cwd, owner ? prefs : new Map());
  s.trust = e.sender.trust;
  return s;
}
