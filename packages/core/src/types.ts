// Provider-neutral types. See docs/architectures/02-agent-loop.md.

export type Mode = "chat" | "assistant" | "coding-discovery" | "coding-edit" | "background";

export type Risk = "read" | "write-local" | "external" | "destructive";

/** Trust level of a message sender (05). */
export type Trust = "owner" | "allowed-sender" | "untrusted";

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string; isError: boolean };

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ContextBlock {
  label: string;
  text: string;
}

export interface ModelRequest {
  model: string;
  /** Stable, cached part. Must not change during a session. */
  prefix: { tools: ToolDef[]; system: string };
  /** Per-turn context, placed after the cache breakpoint. */
  dynamic: ContextBlock[];
  history: Message[];
  maxOutputTokens: number;
}

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  costUsd: number;
}
