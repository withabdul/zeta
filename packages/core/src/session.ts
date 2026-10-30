import type { ToolContext } from "./tools";
import type { Message, Mode, Trust } from "./types";

export class Session {
  readonly history: Message[] = [];
  /** Untrusted content is in the context (05). */
  guarded = false;
  /** Who sends the messages of this session (05). Not the owner: external and destructive tools are denied. */
  trust: Trust = "owner";
  /** State of an engine that keeps its own session (Agent SDK): id to resume, cost reported so far. */
  engine: { sessionId?: string; costUsd: number } = { costUsd: 0 };
  /** Where replies, notices and approvals of this session go: a gateway session key (06). Not stored. */
  origin?: string;
  /**
   * Size of the last request of the Zeta engine, from the provider's usage: input tokens (cached tokens
   * included) and cached tokens. After a compaction, inputTokens is an estimate until the next request.
   */
  context = { inputTokens: 0, cachedTokens: 0 };
  /** Time of the last message of the owner (ms). */
  lastActive = Date.now();
  /** Time of the last compaction (ms). 0 = never. */
  compactedAt = 0;
  /**
   * The skills part of the system prompt (07). The engine sets it at the first turn and keeps it for the session,
   * so the cached prefix does not change. Undefined = not set yet. Not stored.
   */
  skills?: string;

  constructor(
    readonly id: string,
    public mode: Mode,
    readonly cwd: string,
    readonly prefs: Map<string, string> = new Map(),
  ) {}

  toolContext(): ToolContext {
    return { cwd: this.cwd, mode: this.mode, prefs: this.prefs, guarded: this.guarded, origin: this.origin };
  }
}
