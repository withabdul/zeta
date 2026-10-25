import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalRequest, Mode, TurnResult } from "@zeta/core";

export const MODES: Mode[] = ["chat", "assistant-task", "coding-discovery", "coding-edit", "background"];

export type Command =
  | { kind: "prompt"; text: string }
  | { kind: "mode"; mode?: Mode; error?: string }
  | { kind: "model"; model?: string }
  | { kind: "effort"; effort?: string }
  | { kind: "new" }
  | { kind: "cost" }
  | { kind: "help" }
  | { kind: "exit" }
  | { kind: "empty" }
  | { kind: "unknown"; name: string };

export function parseCommand(line: string): Command {
  const text = line.trim();
  if (!text) return { kind: "empty" };
  if (!text.startsWith("/")) return { kind: "prompt", text };
  const [name = "", arg] = text.slice(1).split(/\s+/, 2);
  switch (name) {
    case "mode":
      if (arg === undefined) return { kind: "mode" };
      return MODES.includes(arg as Mode) ? { kind: "mode", mode: arg as Mode } : { kind: "mode", error: `unknown mode: ${arg}` };
    case "model":
      return arg === undefined ? { kind: "model" } : { kind: "model", model: arg };
    case "effort":
      return arg === undefined ? { kind: "effort" } : { kind: "effort", effort: arg };
    case "new":
    case "cost":
    case "help":
    case "exit":
      return { kind: name };
    case "quit":
      return { kind: "exit" };
    default:
      return { kind: "unknown", name };
  }
}

/** One line, cut at max characters. */
export function short(value: unknown, max = 200): string {
  const text = (typeof value === "string" ? value : JSON.stringify(value) ?? "").replace(/\s+/g, " ");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function approvalText(r: ApprovalRequest): string {
  return [`approval needed: ${r.tool}`, `  reason: ${r.reason}`, `  args:   ${short(r.args, 400)}`].join("\n");
}

const usd = (n: number) => `$${n.toFixed(4)}`;

export function resultLine(r: TurnResult, totalUsd: number, guarded: boolean): string {
  const parts = [r.status, `${r.steps} steps`, usd(r.costUsd), `total ${usd(totalUsd)}`];
  if (r.reason) parts.push(r.reason);
  if (guarded) parts.push("guarded");
  return `[${parts.join(" · ")}]`;
}

/** Progress line for a tool call the model makes, or undefined. */
export function progressLines(msg: SDKMessage): string[] {
  if (msg.type !== "assistant") return [];
  const lines: string[] = [];
  for (const block of msg.message.content) {
    if (block.type === "tool_use") lines.push(`→ ${block.name} ${short(block.input, 120)}`);
  }
  return lines;
}
