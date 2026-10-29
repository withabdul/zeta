import { Budget, limitsFor, type Limits } from "./budget";
import { LoopGuard } from "./loop-guard";
import type { PolicyEngine } from "./policy/engine";
import type { Provider } from "./provider";
import type { Session } from "./session";
import type { ToolRegistry } from "./tools";
import type { ContextBlock, MediaSupport, Message, ToolCall, UserInput } from "./types";
import { windowOutput, type OutputStore } from "./window";

export interface ApprovalRequest {
  sessionId: string;
  tool: string;
  args: unknown;
  reason: string;
  guarded: boolean;
  /** Origin of the session (Session.origin). */
  origin?: string;
}

export interface LoopDeps {
  provider: Provider;
  registry: ToolRegistry;
  policy: PolicyEngine;
  outputs: OutputStore;
  /** Asks the owner (05). Resolves false on deny or timeout. */
  approve: (req: ApprovalRequest) => Promise<boolean>;
  model: string;
  /** Undefined = the model default. */
  effort?: string;
  system: string;
  /** Per-turn blocks (memory). userText is the owner's message of the turn. */
  dynamic?: (s: Session, userText: string) => ContextBlock[];
  limits?: Limits;
  maxOutputTokens?: number;
  /** The media that the provider sends to the model. Undefined = none. */
  accepts?: MediaSupport;
  /** Messages the owner sent while the turn runs (steer). Taken after each round of tool calls and given to the model. */
  steer?: () => string[];
  /** Sees the text, the tool calls and the results of the turn, for progress output. */
  onEvent?: (e: TurnEvent) => void;
}

/** Progress of a turn. A result has the same call object as its call event. */
export type TurnEvent =
  | { kind: "text"; text: string }
  | { kind: "call"; call: ToolCall }
  | { kind: "result"; call: ToolCall; output: string; isError: boolean };

/** The text in front of steer messages. */
export const STEER_NOTE = "The owner sent this message while you worked. Read it now and change your work if it asks you to:";

export interface TurnResult {
  status: "done" | "budget" | "loop" | "error" | "stopped";
  text: string;
  steps: number;
  costUsd: number;
  reason?: string;
}

type ToolMessage = Extract<Message, { role: "tool" }>;

export async function runTurn(deps: LoopDeps, s: Session, input: UserInput, signal?: AbortSignal): Promise<TurnResult> {
  const userText = input.text;
  const budget = new Budget(deps.limits ?? limitsFor(s.mode));
  const guard = new LoopGuard();
  const result = (status: TurnResult["status"], text: string, reason?: string): TurnResult => ({
    status,
    text,
    steps: budget.steps,
    costUsd: budget.costUsd,
    reason,
  });

  s.history.push(input.media?.length ? { role: "user", content: userText, media: input.media } : { role: "user", content: userText });

  const stopped = () => result("stopped", "", "stopped by the owner");
  while (true) {
    if (signal?.aborted) return stopped();
    let res;
    try {
      res = await deps.provider.generate(
        {
          model: deps.model,
          prefix: { tools: deps.registry.defs(), system: deps.system },
          dynamic: deps.dynamic?.(s, userText) ?? [],
          history: s.history,
          maxOutputTokens: deps.maxOutputTokens ?? 4096,
          ...(deps.effort ? { effort: deps.effort } : {}),
        },
        signal,
      );
    } catch (e) {
      if (signal?.aborted) return stopped();
      return result("error", "", e instanceof Error ? e.message : String(e));
    }
    budget.charge(res);
    s.context = { inputTokens: res.usage.inputTokens, cachedTokens: res.usage.cachedInputTokens };
    s.history.push({
      role: "assistant",
      content: res.text,
      toolCalls: res.toolCalls,
      ...(res.reasoning ? { reasoning: res.reasoning } : {}),
      ...(res.reasoningDetails?.length ? { reasoningDetails: res.reasoningDetails } : {}),
    });
    if (res.text.trim()) deps.onEvent?.({ kind: "text", text: res.text });

    if (res.toolCalls.length === 0) return result("done", res.text);

    const stop = budget.exhausted();
    if (stop) {
      // Every tool call needs a result, or the next request is invalid.
      for (const call of res.toolCalls) s.history.push(toolMessage(call, `skipped: ${stop}`, true));
      return result("budget", res.text, stop);
    }

    for (const [i, call] of res.toolCalls.entries()) {
      if (signal?.aborted) {
        for (const rest of res.toolCalls.slice(i)) s.history.push(toolMessage(rest, "skipped: stopped by the owner", true));
        return stopped();
      }
      deps.onEvent?.({ kind: "call", call });
      const msg = await executeCall(deps, s, call);
      s.history.push(msg);
      deps.onEvent?.({ kind: "result", call, output: msg.content, isError: msg.isError });
      guard.record(call, msg);
    }

    const loop = guard.tripped();
    if (loop) return result("loop", res.text, loop);

    const texts = deps.steer?.() ?? [];
    if (texts.length) s.history.push({ role: "user", content: [STEER_NOTE, ...texts].join("\n\n") });
  }
}

async function executeCall(deps: LoopDeps, s: Session, call: ToolCall): Promise<ToolMessage> {
  const spec = deps.registry.get(call.name);
  if (!spec) return toolMessage(call, `unknown_tool: ${call.name}`, true);

  const ctx = s.toolContext();
  const parsed = deps.registry.parse(spec, call.args, ctx);
  if (!parsed.ok) return toolMessage(call, parsed.error, true);

  const decision = deps.policy.check(spec, parsed.args, { mode: s.mode, guarded: s.guarded, cwd: s.cwd, sender: s.trust });
  if (decision.kind === "deny") return toolMessage(call, `denied: ${decision.reason}`, true);
  if (decision.kind === "ask") {
    const ok = await deps.approve({
      sessionId: s.id,
      tool: spec.name,
      args: parsed.args,
      reason: decision.reason,
      guarded: s.guarded,
      origin: s.origin,
    });
    if (!ok) return toolMessage(call, `denied_by_owner: ${decision.reason}`, true);
  }

  let out;
  try {
    out = await spec.run(parsed.args, ctx);
  } catch (e) {
    return toolMessage(call, `tool_error: ${e instanceof Error ? e.message : String(e)}`, true);
  }
  if (spec.untrustedOutput) s.guarded = true;
  return toolMessage(call, windowOutput(out.text, spec.output, deps.outputs), out.isError ?? false);
}

function toolMessage(call: ToolCall, content: string, isError: boolean): ToolMessage {
  return { role: "tool", toolCallId: call.id, name: call.name, content, isError };
}
