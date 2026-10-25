import type { ModelRequest, ModelResponse } from "./types";

export interface Provider {
  generate(req: ModelRequest): Promise<ModelResponse>;
}

type Step = Partial<ModelResponse> | ((req: ModelRequest) => Partial<ModelResponse>);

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
      usage: r.usage ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      costUsd: r.costUsd ?? 0,
    };
  }
}
