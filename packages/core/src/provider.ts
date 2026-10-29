import type { ModelRequest, ModelResponse } from "./types";

export interface Provider {
  /** An abort of signal stops the request. */
  generate(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse>;
}

/** One model call without tools that returns JSON for a schema. For small background work (memory writer). */
export interface CompleteRequest {
  /** Undefined = the provider default. */
  model?: string;
  effort?: string;
  system: string;
  prompt: string;
  /** JSON schema of the answer. */
  schema: Record<string, unknown>;
}

export interface CompleteResult {
  data: unknown;
  costUsd: number;
}

export interface Completer {
  complete(req: CompleteRequest): Promise<CompleteResult>;
}

/** Deterministic completer for tests. Records requests; answers from the script in order. */
export class FakeCompleter implements Completer {
  readonly requests: CompleteRequest[] = [];
  private i = 0;

  constructor(private readonly script: (unknown | Error)[]) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    this.requests.push(req);
    if (this.i >= this.script.length) throw new Error("FakeCompleter: script exhausted");
    const step = this.script[this.i++];
    if (step instanceof Error) throw step;
    return { data: step, costUsd: 0.001 };
  }
}

type Step =Partial<ModelResponse> | ((req: ModelRequest) => Partial<ModelResponse>);

/** Deterministic provider for tests. Returns scripted responses in order. */
export class FakeProvider implements Provider {
  readonly requests: ModelRequest[] = [];
  private i = 0;

  constructor(private readonly script: Step[]) {}

  async generate(req: ModelRequest): Promise<ModelResponse> {
    // Copy history so later mutation does not change the recorded request.
    this.requests.push({ ...req, history: [...req.history] });
    const step = this.script[this.i++];
    if (step === undefined) throw new Error("FakeProvider: script exhausted");
    const r = typeof step === "function" ? step(req) : step;
    return {
      text: r.text ?? "",
      toolCalls: r.toolCalls ?? [],
      ...(r.reasoning ? { reasoning: r.reasoning } : {}),
      ...(r.reasoningDetails ? { reasoningDetails: r.reasoningDetails } : {}),
      usage: r.usage ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      costUsd: r.costUsd ?? 0,
    };
  }
}
