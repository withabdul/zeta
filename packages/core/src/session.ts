import type { ToolContext } from "./tools";
import type { Message, Mode } from "./types";

export class Session {
  readonly history: Message[] = [];
  /** Untrusted content is in the context (05). */
  guarded = false;
  /** State of an engine that keeps its own session (Agent SDK): id to resume, cost reported so far. */
  engine: { sessionId?: string; costUsd: number } = { costUsd: 0 };

  constructor(
    readonly id: string,
    public mode: Mode,
    readonly cwd: string,
    readonly prefs: Map<string, string> = new Map(),
  ) {}

  toolContext(): ToolContext {
    return { cwd: this.cwd, mode: this.mode, prefs: this.prefs, guarded: this.guarded };
  }
}
