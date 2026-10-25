import { query, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  limitsFor,
  type ApprovalRequest,
  type Engine,
  type Limits,
  type OutputStore,
  type PolicyEngine,
  type Session,
  type ToolRegistry,
  type TurnResult,
} from "@zeta/core";
import { DEFAULT_BUILTIN_TOOLS } from "./builtin";
import { MCP_SERVER, zetaMcpServer } from "./mcp";
import { policyBridge } from "./policy-bridge";

export interface AgentSdkEngineOptions {
  registry: ToolRegistry;
  policy: PolicyEngine;
  outputs: OutputStore;
  approve: (req: ApprovalRequest) => Promise<boolean>;
  model?: string;
  /** Zeta rules added after the Claude Code system prompt. */
  systemAppend?: string;
  builtinTools?: string[];
  limits?: Limits;
  /** Sees every SDK message, for progress output. */
  onMessage?: (msg: SDKMessage) => void;
  /** Test seam. */
  queryFn?: typeof query;
}

/** Variables the Claude Code process must not inherit or must have, so host settings do not leak in. */
function childEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_AGENT_SDK_CLIENT_APP: "zeta/0.0.0",
  };
}

export class AgentSdkEngine implements Engine {
  readonly name = "claude-agent-sdk";

  constructor(private readonly o: AgentSdkEngineOptions) {}

  async runTurn(s: Session, userText: string): Promise<TurnResult> {
    const limits = this.o.limits ?? limitsFor(s.mode);
    const bridge = policyBridge(this.o, s);
    s.history.push({ role: "user", content: userText });

    const options: Options = {
      cwd: s.cwd,
      model: this.o.model,
      resume: s.engine.sessionId,
      settingSources: [],
      strictMcpConfig: true,
      tools: this.o.builtinTools ?? DEFAULT_BUILTIN_TOOLS,
      mcpServers: { [MCP_SERVER]: zetaMcpServer(this.o.registry, s, this.o.outputs) },
      permissionMode: "default",
      canUseTool: bridge.canUseTool,
      hooks: {
        PreToolUse: [{ hooks: [bridge.preToolUse] }],
        PostToolUse: [{ hooks: [bridge.postToolUse] }],
      },
      maxTurns: limits.maxSteps,
      maxBudgetUsd: limits.maxCostUsd,
      systemPrompt: { type: "preset", preset: "claude_code", append: this.o.systemAppend },
      env: childEnv(),
    };

    let final: TurnResult | undefined;
    try {
      for await (const msg of (this.o.queryFn ?? query)({ prompt: userText, options })) {
        this.o.onMessage?.(msg);
        final = this.handle(s, msg) ?? final;
      }
    } catch (e) {
      // A single-shot query() throws after an error result; keep that result.
      if (!final) return { status: "error", text: "", steps: 0, costUsd: 0, reason: e instanceof Error ? e.message : String(e) };
    }
    if (!final) return { status: "error", text: "", steps: 0, costUsd: 0, reason: "no result message" };
    s.history.push({ role: "assistant", content: final.text, toolCalls: [] });
    return final;
  }

  private handle(s: Session, msg: SDKMessage): TurnResult | undefined {
    if (msg.type === "system" && msg.subtype === "init") {
      s.engine.sessionId = msg.session_id;
      return undefined;
    }
    if (msg.type !== "result") return undefined;

    // total_cost_usd is cumulative for a resumed session: charge only the new part.
    const costUsd = Math.max(0, msg.total_cost_usd - s.engine.costUsd);
    s.engine.costUsd = msg.total_cost_usd;
    s.engine.sessionId = msg.session_id;

    if (msg.subtype === "success") return { status: "done", text: msg.result, steps: msg.num_turns, costUsd };
    const budget = msg.subtype === "error_max_turns" || msg.subtype === "error_max_budget_usd";
    return { status: budget ? "budget" : "error", text: "", steps: msg.num_turns, costUsd, reason: msg.subtype };
  }
}
