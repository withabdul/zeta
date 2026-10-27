import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnEvent } from "@zeta/core";
import { short } from "../ui/format";
import { paint } from "../ui/theme";

// Tool calls of the session, from the SDK messages. The REPL shows one line per call; Ctrl+O shows all of it.

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Undefined while the tool runs. */
  output?: string;
  error?: boolean;
}

export type LogEvent = { kind: "text"; text: string } | { kind: "call"; call: ToolCall } | { kind: "result"; call: ToolCall };

/** "mcp__zeta__memory_search" → "memory_search". */
export const toolName = (name: string) => name.replace(/^mcp__.+?__/, "");

const field = (input: unknown, ...keys: string[]) => {
  for (const k of keys) {
    const v = (input as Record<string, unknown> | undefined)?.[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  return undefined;
};

/** What the call does, in one line: the description when the model gave one, else its main argument. */
export function toolSummary(name: string, input: unknown, max = 100): string {
  const text =
    field(input, "description") ??
    field(input, "file_path", "notebook_path", "pattern", "url", "query", "command", "path", "prompt") ??
    (input && typeof input === "object" && Object.keys(input).length ? JSON.stringify(input) : "");
  return short(text, max);
}

/** The text of a tool_result content: a string or a list of blocks. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === undefined ? "" : JSON.stringify(content);
  return content
    .map((b) => (b?.type === "text" ? b.text : b?.type === "image" ? "[image]" : JSON.stringify(b)))
    .join("\n");
}

const lineCount = (t: string) => (t ? t.replace(/\n$/, "").split("\n").length : 0);

/** "12 lines", "no output", or the first line of an error. */
export function resultSummary(call: ToolCall): string {
  const out = call.output ?? "";
  if (call.error) return `error: ${short(out.split("\n")[0] ?? "", 100)}`;
  const n = lineCount(out);
  return n === 0 ? "no output" : n === 1 ? short(out.trim(), 100) : `${n} lines`;
}

/** REPL line for a call: "● Bash  List files in src". */
export function callLine(call: ToolCall): string {
  return `${paint("●", "accent")} ${paint(toolName(call.name), "bold")}  ${paint(toolSummary(call.name, call.input), "muted")}`;
}

/** REPL line for a result. Names the call when other lines came between them (calls that run in parallel). */
export function doneLine(call: ToolCall, named: boolean): string {
  const name = named ? `${toolName(call.name)}: ` : "";
  const more = call.error || lineCount(call.output ?? "") > 1;
  const hint = more ? paint(" (ctrl+o)", "muted") : "";
  return `  ${paint("⎿", "muted")} ${paint(`${name}${resultSummary(call)}`, call.error ? "err" : "muted")}${hint}`;
}

export class ToolLog {
  readonly calls: ToolCall[] = [];
  private byId = new Map<string, ToolCall>();
  private listeners = new Set<() => void>();

  /** Called on each change; returns the unsubscribe function. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Records the calls and results in the message. Returns what the REPL shows, in order. */
  add(msg: SDKMessage): LogEvent[] {
    const events: LogEvent[] = [];
    if (msg.type === "assistant") {
      // Text of a subagent goes to its parent, not to the owner.
      const sub = msg.parent_tool_use_id !== null;
      for (const b of msg.message.content) {
        if (b.type === "text" && b.text.trim() && !sub) events.push({ kind: "text", text: b.text });
        if (b.type !== "tool_use") continue;
        const call: ToolCall = { id: b.id, name: b.name, input: b.input };
        this.calls.push(call);
        this.byId.set(call.id, call);
        events.push({ kind: "call", call });
      }
    } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
      for (const b of msg.message.content) {
        if (typeof b !== "object" || b.type !== "tool_result") continue;
        const call = this.byId.get(b.tool_use_id);
        if (!call) continue;
        call.output = resultText(b.content);
        call.error = b.is_error === true;
        events.push({ kind: "result", call });
      }
    }
    if (events.some((e) => e.kind !== "text")) this.listeners.forEach((fn) => fn());
    return events;
  }

  /** The same for an event of the Zeta engine. */
  record(e: TurnEvent): LogEvent[] {
    if (e.kind === "text") return [{ kind: "text", text: e.text }];
    if (e.kind === "call") {
      const call: ToolCall = { id: e.call.id, name: e.call.name, input: e.call.args };
      this.calls.push(call);
      this.byId.set(call.id, call);
      this.listeners.forEach((fn) => fn());
      return [{ kind: "call", call }];
    }
    const call = this.byId.get(e.call.id);
    if (!call) return [];
    call.output = e.output;
    call.error = e.isError;
    this.listeners.forEach((fn) => fn());
    return [{ kind: "result", call }];
  }

  /** Calls that have no result yet. */
  running(): ToolCall[] {
    return this.calls.filter((c) => c.output === undefined);
  }

  clear() {
    this.calls.length = 0;
    this.byId.clear();
    this.listeners.forEach((fn) => fn());
  }
}
