import {
  query,
  type AccountInfo,
  type EffortLevel,
  type HookCallback,
  type ModelInfo,
  type Options,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  limitsFor,
  PDF_MIME,
  sessionSkills,
  STEER_NOTE,
  type ApprovalRequest,
  type CompleteRequest,
  type CompleteResult,
  type Completer,
  type ContextBlock,
  type Engine,
  type Limits,
  type Media,
  type MediaSupport,
  type OutputStore,
  type PolicyEngine,
  type Session,
  type ToolRegistry,
  type TurnResult,
  type UserInput,
} from "@zeta/core";
import { readFile } from "node:fs/promises";
import { DEFAULT_BUILTIN_TOOLS } from "./builtin";
import { MCP_SERVER, zetaMcpServer } from "./mcp";
import { policyBridge } from "./policy-bridge";
import { CORE_PROMPT, contextBlock, dynamicBlocks } from "./prompt";

export interface AgentSdkEngineOptions {
  registry: ToolRegistry;
  policy: PolicyEngine;
  outputs: OutputStore;
  approve: (req: ApprovalRequest) => Promise<boolean>;
  model?: string;
  /** Undefined = the model default. */
  effort?: EffortLevel;
  /** Stored Anthropic key. ANTHROPIC_API_KEY in the environment wins. */
  apiKey?: string;
  /** Per-turn blocks after the <context> block (memory). Same role as LoopDeps.dynamic. */
  dynamic?: (s: Session, userText: string) => ContextBlock[];
  /** The owner's IANA time zone for the date in <context>. Undefined = the system zone. */
  timeZone?: string;
  /** Replaces CORE_PROMPT. */
  systemPrompt?: string;
  /** The skills part of the system prompt for a working directory (07). Read once for each session. Undefined = no skills. */
  skills?: (cwd: string) => string;
  builtinTools?: string[];
  limits?: Limits;
  /** Model calls per turn, read before each turn (the config can change). Undefined = MAX_STEPS. `limits` wins. */
  maxSteps?: () => number;
  /** Messages the owner sent while the turn runs (steer). Taken after each tool call and given to the model. */
  steer?: () => string[];
  /** Sees every SDK message, for progress output. */
  onMessage?: (msg: SDKMessage) => void;
  /** Test seam. */
  queryFn?: typeof query;
}

/** Variables the Claude Code process must not inherit or must have, so host settings do not leak in. */
function childEnv(apiKey?: string): Record<string, string | undefined> {
  return {
    ...process.env,
    ...(apiKey && !process.env.ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY: apiKey } : {}),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_AGENT_SDK_CLIENT_APP: "zeta/0.0.0",
  };
}

/** PostToolUse hook that gives the steer messages to the model with the tool result. */
export function steerHook(take: () => string[], s: Session): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    const texts = take();
    if (!texts.length) return {};
    for (const content of texts) s.history.push({ role: "user", content });
    const additionalContext = [STEER_NOTE, ...texts].join("\n\n");
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } };
  };
}

export interface EngineInfo {
  models: ModelInfo[];
  account: AccountInfo;
}

const COMPLETE_MAX_TURNS = 3;
const COMPLETE_MAX_USD = 0.1;

/**
 * The prompt of a turn. Text only: a string, as before. With images or PDF files: one streaming-input
 * message with base64 image and document blocks (the SDK takes them only in streaming input).
 */
export async function turnPrompt(text: string, media: Media[] = []): Promise<string | AsyncIterable<SDKUserMessage>> {
  const files = media.filter((m) => m.kind === "image" || (m.kind === "document" && m.mime === PDF_MIME));
  if (!files.length) return text;
  const blocks = await Promise.all(
    files.map(async (m) => ({
      type: m.kind === "image" ? ("image" as const) : ("document" as const),
      source: { type: "base64" as const, media_type: m.mime, data: await readFile(m.path, "base64") },
    })),
  );
  const message = {
    type: "user",
    message: { role: "user", content: [{ type: "text", text }, ...blocks] },
    parent_tool_use_id: null,
  } as SDKUserMessage;
  return (async function* () {
    yield message;
  })();
}

export class AgentSdkEngine implements Engine, Completer {
  readonly name = "claude-agent-sdk";
  /** Claude reads images (PNG, JPEG, GIF, WebP) and PDF files, not video. */
  readonly accepts: MediaSupport = { image: true, video: false, pdf: true };
  /** The SDK keeps images and PDF files in its history: they go again with each next message. */
  readonly keepsMedia = true;
  /** The model for the next turn. Undefined = the SDK default. */
  model: string | undefined;
  /** The effort for the next turn. Undefined = the model default. */
  effort: EffortLevel | undefined;
  /** The owner's IANA time zone for the next turn. Undefined = the system zone. */
  timeZone: string | undefined;
  private apiKey: string | undefined;
  private info?: Promise<EngineInfo>;

  constructor(private readonly o: AgentSdkEngineOptions) {
    this.model = o.model;
    this.effort = o.effort;
    this.timeZone = o.timeZone;
    this.apiKey = o.apiKey;
  }

  /** Uses the key from the next turn, and loads the models and account again. */
  setApiKey(key: string | undefined) {
    this.apiKey = key;
    this.info = undefined;
  }

  /** Models the SDK supports and the login. One idle Claude Code process starts on the first call; the result is kept. */
  inspect(cwd: string): Promise<EngineInfo> {
    this.info ??= this.fetchInfo(cwd).catch((e) => {
      this.info = undefined;
      throw e;
    });
    return this.info;
  }

  async listModels(cwd: string): Promise<ModelInfo[]> {
    return (await this.inspect(cwd)).models;
  }

  private async fetchInfo(cwd: string): Promise<EngineInfo> {
    let stop!: () => void;
    const stopped = new Promise<void>((r) => (stop = r));
    // Streaming input that sends no message, so no API call occurs.
    async function* idle(): AsyncGenerator<SDKUserMessage> {
      await stopped;
    }
    const q = (this.o.queryFn ?? query)({ prompt: idle(), options: { cwd, settingSources: [], strictMcpConfig: true, env: childEnv(this.apiKey) } });
    try {
      const [models, account] = await Promise.all([q.supportedModels(), q.accountInfo()]);
      return { models, account };
    } finally {
      stop();
      q.close();
    }
  }

  /**
   * One call without tools that returns JSON for the schema (Completer). Same isolation as a turn;
   * the session is not saved. The SDK checks the answer against the schema.
   */
  async complete(req: CompleteRequest): Promise<CompleteResult> {
    // The CLI validator does not know the draft 2020-12 meta-schema that z.toJSONSchema() puts in
    // "$schema" and rejects the schema. The keyword has no effect on validation, so remove it.
    const { $schema: _, ...schema } = req.schema;
    const options: Options = {
      cwd: process.cwd(),
      model: req.model,
      effort: req.effort as EffortLevel | undefined,
      settingSources: [],
      strictMcpConfig: true,
      tools: [],
      persistSession: false,
      outputFormat: { type: "json_schema", schema },
      // Structured output may need a retry turn.
      maxTurns: COMPLETE_MAX_TURNS,
      maxBudgetUsd: COMPLETE_MAX_USD,
      systemPrompt: req.system,
      env: childEnv(this.apiKey),
    };
    let result: Extract<SDKMessage, { type: "result" }> | undefined;
    try {
      for await (const msg of (this.o.queryFn ?? query)({ prompt: req.prompt, options })) {
        if (msg.type === "result") result = msg;
      }
    } catch (e) {
      if (!result) throw e;
    }
    if (!result) throw new Error("complete: no result message");
    if (result.subtype !== "success") throw new Error(`complete: ${result.subtype}`);
    if (result.structured_output === undefined) throw new Error("complete: no structured output");
    return { data: result.structured_output, costUsd: result.total_cost_usd };
  }

  async runTurn(s: Session, input: UserInput, signal?: AbortSignal): Promise<TurnResult> {
    const userText = input.text;
    const limits = this.o.limits ?? limitsFor(s.mode, this.o.maxSteps?.());
    const bridge = policyBridge(this.o, s);
    s.history.push(input.media?.length ? { role: "user", content: userText, media: input.media } : { role: "user", content: userText });
    const stopped = (): TurnResult => ({ status: "stopped", text: "", steps: 0, costUsd: 0, reason: "stopped by the owner" });
    if (signal?.aborted) return stopped();
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    const options: Options = {
      cwd: s.cwd,
      model: this.model,
      effort: this.effort,
      resume: s.engine.sessionId,
      settingSources: [],
      strictMcpConfig: true,
      tools: this.o.builtinTools ?? DEFAULT_BUILTIN_TOOLS,
      mcpServers: { [MCP_SERVER]: zetaMcpServer(this.o.registry, s, this.o.outputs) },
      permissionMode: "default",
      canUseTool: bridge.canUseTool,
      hooks: {
        PreToolUse: [{ hooks: [bridge.preToolUse] }],
        PostToolUse: [{ hooks: [bridge.postToolUse, ...(this.o.steer ? [steerHook(this.o.steer, s)] : [])] }],
      },
      maxTurns: limits.maxSteps,
      maxBudgetUsd: limits.maxCostUsd,
      systemPrompt: (this.o.systemPrompt ?? CORE_PROMPT) + sessionSkills(s, this.o.skills),
      env: childEnv(this.apiKey),
      abortController: abort,
    };

    let final: TurnResult | undefined;
    try {
      // History keeps the owner's text; only the request gets the per-turn context.
      const text = [contextBlock(s, new Date(), this.timeZone), dynamicBlocks(this.o.dynamic?.(s, userText) ?? []), userText].filter(Boolean).join("\n\n");
      const prompt = await turnPrompt(text, input.media);
      for await (const msg of (this.o.queryFn ?? query)({ prompt, options })) {
        this.o.onMessage?.(msg);
        final = this.handle(s, msg) ?? final;
      }
    } catch (e) {
      if (abort.signal.aborted) return stopped();
      // A single-shot query() throws after an error result; keep that result.
      if (!final) return { status: "error", text: "", steps: 0, costUsd: 0, reason: e instanceof Error ? e.message : String(e) };
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (abort.signal.aborted) return stopped();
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
