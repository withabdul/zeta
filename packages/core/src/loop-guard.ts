import type { Message, ToolCall } from "./types";

/** Stops repeated actions and repeated errors (02, from P12/P13). */
export class LoopGuard {
  private readonly calls = new Map<string, number>();
  private readonly errors = new Map<string, number>();

  constructor(private readonly limit = 3) {}

  record(call: ToolCall, result: Extract<Message, { role: "tool" }>): void {
    const key = `${call.name}:${JSON.stringify(call.args)}`;
    this.calls.set(key, (this.calls.get(key) ?? 0) + 1);
    if (result.isError) this.errors.set(result.content, (this.errors.get(result.content) ?? 0) + 1);
  }

  tripped(): string | undefined {
    for (const [key, n] of this.calls) if (n >= this.limit) return `repeated_call: ${key}`;
    for (const [err, n] of this.errors) if (n >= this.limit) return `repeated_error: ${err.slice(0, 80)}`;
    return undefined;
  }
}
