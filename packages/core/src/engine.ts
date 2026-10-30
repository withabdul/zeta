import { limitsFor } from "./budget";
import { compactHistory, dropOldMedia, estimateTokens, stubOld, type CompactReport, type Compactor } from "./compact";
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
  /** The engine sends old images again with each next message until /new (MEDIA_HINT). The Zeta engine removes them after a few turns. */
  readonly keepsMedia?: boolean;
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
  /** The skills part of the system prompt for a working directory (07). Read once for each session. Undefined = no skills. */
  skills?: (cwd: string) => string;
  /** The media that a model reads. Undefined = none. */
  accepts?: (model: string) => MediaSupport;
  /** The effort levels of a model. Undefined or empty = the model has none, so no effort is sent. */
  efforts?: (model: string) => readonly string[];
  /** One-shot structured calls (memory writer, heartbeat router). */
  completer?: Completer;
  /** Context window of a model in tokens. Undefined = no compaction at a size limit. */
  contextWindow?: (model: string) => number;
  /** Model calls per turn, read before each turn (the config can change). Undefined = MAX_STEPS. `limits` wins. */
  maxSteps?: () => number;
  /** Compaction limits, read before each turn (the config can change). Undefined = 70 percent and 6 hours. */
  sessionLimits?: () => SessionLimits;
  /** The model call that writes a summary. Undefined = the completer with the model of the turns. */
  compactor?: () => Compactor;
  /** After a compaction before a turn, or a failed one (for the log). */
  onCompact?: (s: Session, e: CompactEvent) => void;
  /** Test seam. */
  now?: () => number;
}

export interface SessionLimits {
  /** Compact when the last request used this percent of the context window. */
  compactPercent: number;
  /** Compact after this many hours without a message. 0 = never. */
  idleHours: number;
}

/** Why a compaction runs: the owner's /compact, the size limit, or idle time. */
export type CompactWhy = "owner" | "limit" | "idle";

export type CompactEvent = { why: CompactWhy } & ({ report: CompactReport } | { error: string });

const DEFAULT_LIMITS: SessionLimits = { compactPercent: 70, idleHours: 6 };

const NO_MEDIA: MediaSupport = { image: false, video: false };

/** The skills part of the system prompt of a session: read at its first turn, then the same text (cache rule, 02). */
export function sessionSkills(s: Session, skills: ((cwd: string) => string) | undefined): string {
  if (!skills) return "";
  s.skills ??= skills(s.cwd);
  return s.skills;
}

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

  /** The context window of the model of the next turn, or undefined when the engine has no lookup. */
  get contextWindow(): number | undefined {
    return this.o.contextWindow?.(this.modelId);
  }

  private get limits(): SessionLimits {
    return this.o.sessionLimits?.() ?? DEFAULT_LIMITS;
  }

  /** True when the session had no message for idleHours and was not compacted after its last message. */
  idle(s: Session, now = this.o.now?.() ?? Date.now()): boolean {
    const { idleHours } = this.limits;
    return idleHours > 0 && s.history.length > 0 && s.compactedAt <= s.lastActive && now - s.lastActive >= idleHours * 3_600_000;
  }

  /**
   * Replaces the old history of the session with a summary. Undefined when nothing is old enough.
   * Throws when the model call fails; the history stays as it was. Do not call it while a turn of the session runs.
   */
  compact(s: Session): Promise<CompactReport | undefined> {
    const c = this.o.compactor?.() ?? { completer: this, model: this.modelId, effort: this.effort };
    return compactHistory(s, c, undefined, this.o.now?.() ?? Date.now());
  }

  /** Compaction at idle time or at the size limit, else stubs above half the limit, and old media out. */
  private async beforeTurn(s: Session) {
    const { compactPercent } = this.limits;
    const window = this.contextWindow;
    const limit = window ? (window * compactPercent) / 100 : Infinity;
    const why: CompactWhy | undefined = this.idle(s) ? "idle" : s.context.inputTokens >= limit ? "limit" : undefined;
    if (why) {
      try {
        const report = await this.compact(s);
        if (report) this.o.onCompact?.(s, { why, report });
      } catch (e) {
        this.o.onCompact?.(s, { why, error: e instanceof Error ? e.message : String(e) });
      }
    } else if (s.context.inputTokens >= limit / 2) {
      const before = estimateTokens(s.history);
      if (stubOld(s.history, (text) => this.o.outputs.save(text))) {
        s.context = { inputTokens: Math.max(0, s.context.inputTokens - before + estimateTokens(s.history)), cachedTokens: 0 };
      }
    }
    dropOldMedia(s.history);
    s.lastActive = this.o.now?.() ?? Date.now();
  }

  async runTurn(s: Session, input: UserInput, signal?: AbortSignal): Promise<TurnResult> {
    await this.beforeTurn(s);
    const deps: LoopDeps = {
      ...this.o,
      model: this.modelId,
      effort: this.effortFor(this.modelId, this.effort),
      system: (this.o.system ?? corePrompt()) + sessionSkills(s, this.o.skills),
      accepts: this.accepts,
      limits: this.o.limits ?? limitsFor(s.mode, this.o.maxSteps?.()),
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
