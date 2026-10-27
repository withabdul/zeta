import { runTurn, type LoopDeps, type TurnResult } from "./loop";
import { contextLines, corePrompt } from "./prompt";
import type { CompleteRequest, CompleteResult, Completer } from "./provider";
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

export interface ZetaEngineOptions extends Omit<LoopDeps, "model" | "effort" | "system" | "accepts"> {
  /** Undefined = defaultModel. */
  model?: string;
  defaultModel: string;
  /** Undefined = the model default. */
  effort?: string;
  /** The owner's IANA time zone for the date in <context>. Undefined = the system zone. */
  timeZone?: string;
  /** Replaces the core prompt. */
  system?: string;
  /** The media that a model reads. Undefined = none. */
  accepts?: (model: string) => MediaSupport;
  /** The effort levels of a model. Undefined or empty = the model has none, so no effort is sent. */
  efforts?: (model: string) => readonly string[];
  /** One-shot structured calls (memory writer, heartbeat router). */
  completer?: Completer;
}

const NO_MEDIA: MediaSupport = { image: false, video: false };

export class ZetaEngine implements Engine, Completer {
  readonly name = "zeta";
  /** The model for the next turn. Undefined = the default model. */
  model: string | undefined;
  /** The effort for the next turn. Undefined = the model default. A level that the model does not have is not sent. */
  effort: string | undefined;
  /** The owner's IANA time zone for the next turn. Undefined = the system zone. */
  timeZone: string | undefined;

  constructor(private readonly o: ZetaEngineOptions) {
    this.model = o.model;
    this.effort = o.effort;
    this.timeZone = o.timeZone;
  }

  private get modelId() {
    return this.model ?? this.o.defaultModel;
  }

  get accepts(): MediaSupport {
    return this.o.accepts?.(this.modelId) ?? NO_MEDIA;
  }

  /** The effort to send: undefined when the model does not have it (the API rejects an unknown level). */
  private effortFor(model: string, effort: string | undefined): string | undefined {
    return effort && this.o.efforts?.(model).includes(effort) ? effort : undefined;
  }

  runTurn(s: Session, input: UserInput, signal?: AbortSignal): Promise<TurnResult> {
    const deps: LoopDeps = {
      ...this.o,
      model: this.modelId,
      effort: this.effortFor(this.modelId, this.effort),
      system: this.o.system ?? corePrompt(),
      accepts: this.accepts,
      // The <context> block first, then the other blocks (memory). Only the request gets them.
      dynamic: (session, userText) => [
        { label: "context", text: contextLines(session, new Date(), this.timeZone) },
        ...(this.o.dynamic?.(session, userText) ?? []),
      ],
    };
    return runTurn(deps, s, input, signal);
  }

  complete(req: CompleteRequest): Promise<CompleteResult> {
    if (!this.o.completer) return Promise.reject(new Error("complete: this engine has no completer"));
    const model = req.model ?? this.o.defaultModel;
    return this.o.completer.complete({ ...req, model, effort: this.effortFor(model, req.effort) });
  }
}
