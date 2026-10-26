import { runTurn, type LoopDeps, type TurnResult } from "./loop";
import type { Session } from "./session";

/**
 * One way to run a turn. Zeta has two engines (README D11):
 * - ZetaEngine: own loop (runTurn) over a Provider.
 * - AgentSdkEngine (@zeta/claude-agent): the Claude Agent SDK loop, with Zeta policy and tools.
 * The eval (08) compares them on the same tasks.
 */
export interface Engine {
  readonly name: string;
  /** An abort of signal stops the turn with status "stopped" (/stop, 06). */
  runTurn(session: Session, userText: string, signal?: AbortSignal): Promise<TurnResult>;
}

export class ZetaEngine implements Engine {
  readonly name = "zeta";

  constructor(private readonly deps: LoopDeps) {}

  runTurn(session: Session, userText: string, signal?: AbortSignal): Promise<TurnResult> {
    return runTurn(this.deps, session, userText, signal);
  }
}
