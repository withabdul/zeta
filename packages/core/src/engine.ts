import { runTurn, type LoopDeps, type TurnResult } from "./loop";
import type { Session } from "./session";
import type { MediaSupport, UserInput } from "./types";

/**
 * One way to run a turn. Zeta has two engines (README D11):
 * - ZetaEngine: own loop (runTurn) over a Provider.
 * - AgentSdkEngine (@zeta/claude-agent): the Claude Agent SDK loop, with Zeta policy and tools.
 * The eval (08) compares them on the same tasks.
 */
export interface Engine {
  readonly name: string;
  /** The media that the model reads. prepareInput removes or converts the other media before the turn. */
  readonly accepts: MediaSupport;
  /** An abort of signal stops the turn with status "stopped" (/stop, 06). */
  runTurn(session: Session, input: UserInput, signal?: AbortSignal): Promise<TurnResult>;
}

export class ZetaEngine implements Engine {
  readonly name = "zeta";
  readonly accepts: MediaSupport;

  constructor(private readonly deps: LoopDeps) {
    // No provider adapter sends media yet (item 4 of the roadmap).
    this.accepts = deps.accepts ?? { image: false, video: false };
  }

  runTurn(session: Session, input: UserInput, signal?: AbortSignal): Promise<TurnResult> {
    return runTurn(this.deps, session, input, signal);
  }
}
