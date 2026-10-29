import type { CompleteRequest, CompleteResult, Completer, ContextBlock, Message, ModelRequest, ModelResponse, Provider, ToolCall, ToolDef } from "@zeta/core";
import { dynamicBlocks } from "@zeta/core";
import { readFile } from "node:fs/promises";

// Provider for OpenAI-compatible Chat Completions APIs (Alibaba Model Studio, Netra and others). No streaming:
// the endpoints of Alibaba do not allow tools together with stream.

export interface OpenAiOptions {
  /** Base URL up to and without "/chat/completions", for example ".../compatible-mode/v1". */
  baseUrl: string;
  /** Read for each request, so a new key works at once. */
  apiKey: () => string | undefined;
  /** Provider name for error text. */
  name: string;
  /**
   * Send ModelRequest.maxOutputTokens as max_completion_tokens. Default true. False = the model's own limit:
   * for thinking models the limit counts the thinking too, and a small limit leaves no room for the answer.
   */
  sendMaxTokens?: boolean;
  /**
   * How the effort goes to the API. "reasoning_effort" (default): a top-level field.
   * "reasoning": the OpenRouter form, `reasoning: { effort }`.
   */
  effortField?: "reasoning_effort" | "reasoning";
  /** The price of a model. Undefined, or no price for the model = cost 0 (plans with a quota). */
  price?: (model: string) => TokenPrice | undefined;
  /** Time limit of one request. Undefined = 10 minutes. */
  timeoutMs?: number;
  /** Test seam. */
  fetchFn?: typeof fetch;
}

type Json = Record<string, any>;

/** USD per token. */
export interface TokenPrice {
  input: number;
  cachedInput: number;
  output: number;
}

/** The cost of one call. Cached input tokens are part of prompt_tokens. */
export function callCost(usage: Json | undefined, price: TokenPrice | undefined): number {
  if (!price || !usage) return 0;
  const input = usage.prompt_tokens ?? 0;
  const cached = Math.min(usage.prompt_tokens_details?.cached_tokens ?? 0, input);
  return (input - cached) * price.input + cached * price.cachedInput + (usage.completion_tokens ?? 0) * price.output;
}

const TIMEOUT_MS = 10 * 60_000;

const cutError = (name: string) => `${name}: the output limit cut the answer (the thinking counts toward the limit). Try a lower effort.`;

/** The tool list in the OpenAI format. z.toJSONSchema() adds "$schema"; the APIs do not need it. */
export function toolDefs(tools: ToolDef[]): Json[] {
  return tools.map((t) => {
    const { $schema: _, ...parameters } = t.inputSchema;
    return { type: "function", function: { name: t.name, description: t.description, parameters } };
  });
}

async function userContent(m: Extract<Message, { role: "user" }>, prefix: string): Promise<string | Json[]> {
  const text = prefix ? `${prefix}\n\n${m.content}` : m.content;
  const images = (m.media ?? []).filter((x) => x.kind === "image");
  if (!images.length) return text;
  const parts = await Promise.all(
    images.map(async (x) => ({ type: "image_url", image_url: { url: `data:${x.mime};base64,${await readFile(x.path, "base64")}` } })),
  );
  return [{ type: "text", text }, ...parts];
}

/**
 * The messages of a request. The per-turn blocks go in front of the last user message, as in the Agent SDK engine;
 * history keeps the owner's text.
 */
export async function toMessages(system: string, dynamic: ContextBlock[], history: Message[]): Promise<Json[]> {
  const lastUser = history.findLastIndex((m) => m.role === "user");
  const prefix = dynamicBlocks(dynamic);
  const out: Json[] = [{ role: "system", content: system }];
  for (const [i, m] of history.entries()) {
    if (m.role === "user") out.push({ role: "user", content: await userContent(m, i === lastUser ? prefix : "") });
    else if (m.role === "tool") out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
    else
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(m.toolCalls.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function",
                // Arguments that were not valid JSON stay as the model wrote them.
                function: { name: c.name, arguments: typeof c.args === "string" ? c.args : JSON.stringify(c.args ?? {}) },
              })),
            }
          : {}),
        // Thinking models (Qwen 3.8, DeepSeek, GLM, Kimi) need their thinking back, in its own field. Details
        // (Netra, OpenRouter) go back as the provider gave them; they have the text already.
        ...(m.reasoningDetails?.length ? { reasoning_details: m.reasoningDetails } : m.reasoning ? { reasoning_content: m.reasoning } : {}),
      });
  }
  return out;
}

/** The tool calls of a response. Arguments that are not valid JSON stay a string; the tool parser rejects them. */
export function parseToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((c: Json, i) => {
    const text = c?.function?.arguments;
    let args: unknown = text;
    if (typeof text === "string") {
      try {
        args = text.trim() ? JSON.parse(text) : {};
      } catch {
        // Keep the string.
      }
    }
    return { id: typeof c?.id === "string" && c.id ? c.id : `call_${i}`, name: String(c?.function?.name ?? ""), args };
  });
}

/** The first JSON object in a model answer, also inside a ```json fence. */
export function parseJsonAnswer(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const body = (fenced ?? text).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start === -1 || end <= start) throw new Error("complete: the answer has no JSON object");
    return JSON.parse(body.slice(start, end + 1));
  }
}

export class OpenAiProvider implements Provider, Completer {
  constructor(private readonly o: OpenAiOptions) {}

  private effort(effort: string | undefined): Json {
    if (!effort) return {};
    return this.o.effortField === "reasoning" ? { reasoning: { effort } } : { reasoning_effort: effort };
  }

  private async post(body: Json, signal?: AbortSignal): Promise<Json> {
    const key = this.o.apiKey();
    if (!key) throw new Error(`${this.o.name}: no API key`);
    const timeout = AbortSignal.timeout(this.o.timeoutMs ?? TIMEOUT_MS);
    const res = await (this.o.fetchFn ?? fetch)(`${this.o.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await res.text();
    let data: Json | undefined;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    if (!res.ok) {
      const message = data?.error?.message ?? (text.slice(0, 200) || res.statusText);
      throw new Error(`${this.o.name}: HTTP ${res.status}: ${String(message).trim()}`);
    }
    if (!data) throw new Error(`${this.o.name}: the answer is not JSON`);
    return data;
  }

  async generate(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse> {
    const tools = toolDefs(req.prefix.tools);
    const data = await this.post(
      {
        model: req.model,
        messages: await toMessages(req.prefix.system, req.dynamic, req.history),
        ...(tools.length ? { tools } : {}),
        ...(this.o.sendMaxTokens === false ? {} : { max_completion_tokens: req.maxOutputTokens }),
        ...this.effort(req.effort),
      },
      signal,
    );
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error(`${this.o.name}: the answer has no message`);
    const text = typeof msg.content === "string" ? msg.content : "";
    const toolCalls = parseToolCalls(msg.tool_calls);
    // A cut answer without text or calls would end the turn as an empty answer: make it an error that says why.
    if (data.choices[0].finish_reason === "length" && !text.trim() && !toolCalls.length) throw new Error(cutError(this.o.name));
    const usage = data.usage ?? {};
    // Alibaba gives reasoning_content; Netra and OpenRouter give reasoning and reasoning_details.
    const reasoning = [msg.reasoning_content, msg.reasoning].find((r) => typeof r === "string" && r);
    return {
      text,
      toolCalls,
      ...(reasoning ? { reasoning } : {}),
      ...(Array.isArray(msg.reasoning_details) && msg.reasoning_details.length ? { reasoningDetails: msg.reasoning_details } : {}),
      usage: {
        inputTokens: usage.prompt_tokens ?? 0,
        cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
        outputTokens: usage.completion_tokens ?? 0,
      },
      costUsd: callCost(usage, this.o.price?.(req.model)),
    };
  }

  /**
   * One call without tools that returns JSON (Completer). The schema goes in the system prompt: not all models
   * of a provider support response_format. The caller checks the data against its schema.
   */
  async complete(req: CompleteRequest): Promise<CompleteResult> {
    if (!req.model) throw new Error(`${this.o.name}: complete needs a model`);
    const { $schema: _, ...schema } = req.schema;
    const system = `${req.system}\n\nAnswer with one JSON object and nothing else. The object must match this JSON schema:\n${JSON.stringify(schema)}`;
    const data = await this.post({
      model: req.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: req.prompt },
      ],
      ...this.effort(req.effort),
    });
    const text = data.choices?.[0]?.message?.content;
    if (data.choices?.[0]?.finish_reason === "length") throw new Error(`complete: ${cutError(this.o.name)}`);
    if (typeof text !== "string" || !text.trim()) throw new Error("complete: empty answer");
    return { data: parseJsonAnswer(text), costUsd: callCost(data.usage, this.o.price?.(req.model)) };
  }

  /** Error text, or undefined when the key works. A provider without a model list cannot check, so the key is kept. */
  async checkKey(key: string): Promise<string | undefined> {
    try {
      const res = await (this.o.fetchFn ?? fetch)(`${this.o.baseUrl}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok || res.status === 404) return undefined;
      return res.status === 401 || res.status === 403 ? `key rejected (${res.status})` : `check failed (HTTP ${res.status})`;
    } catch (e) {
      return `check failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}
