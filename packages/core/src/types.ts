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

/** An image, a video or a document (PDF, text or code) from a sender (a channel saved it to disk). */
export interface Media {
  kind: "image" | "video" | "document";
  /** Absolute path of the file. */
  path: string;
  mime: string;
  /** File name from the channel, if it has one. */
  name?: string;
}

/** One message of the owner: text and media. Each engine converts it to the format of its provider. */
export interface UserInput {
  text: string;
  media?: Media[];
}

/** The media kinds that the model of an engine can read. */
export interface MediaSupport {
  image: boolean;
  video: boolean;
  /** The model reads PDF files (pages as text and images). Without it, a PDF goes as its text. */
  pdf?: boolean;
}

export type Message =
  | { role: "user"; content: string; media?: Media[] }
  | {
      role: "assistant";
      content: string;
      toolCalls: ToolCall[];
      /** Thinking text of the model. Some providers need it back in the next requests. */
      reasoning?: string;
      /** Thinking blocks in the provider's own form (signatures, encrypted parts). They go back unchanged. */
      reasoningDetails?: unknown[];
    }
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
  /** Effort level, a value that the model supports. Undefined = the model default. */
  effort?: string;
}

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  reasoning?: string;
  reasoningDetails?: unknown[];
  usage: Usage;
  costUsd: number;
}
