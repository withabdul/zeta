import type { ApprovalRequest, Mode, TurnResult } from "@zeta/core";

export const MODES: Mode[] = ["chat", "assistant", "coding-discovery", "coding-edit", "background"];

export type Command =
  | { kind: "prompt"; text: string }
  | { kind: "mode"; mode?: Mode; error?: string }
  | { kind: "model"; model?: string }
  | { kind: "effort"; effort?: string }
  | { kind: "queue"; text?: string }
  | { kind: "steer"; on?: boolean; error?: string }
  | { kind: "memory"; action?: "set" | "forget" | "history"; subject?: string; value?: string; error?: string }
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
    case "queue": {
      // The full rest of the line, not only the first word.
      const rest = text.slice(1 + name.length).trim();
      return rest ? { kind: "queue", text: rest } : { kind: "queue" };
    }
    case "steer":
      if (arg === undefined) return { kind: "steer" };
      return arg === "on" || arg === "off" ? { kind: "steer", on: arg === "on" } : { kind: "steer", error: "use /steer on or /steer off" };
    case "memory":
      return parseMemory(text.slice(1 + name.length).trim());
    case "new":
    case "cost":
    case "help":
    case "exit":
      return { kind: name };
    case "quit":
    case "q":
      return { kind: "exit" };
    default:
      return { kind: "unknown", name };
  }
}

const MEMORY_USAGE = "use /memory, /memory set <subject> <value>, /memory forget <subject> or /memory history <subject>";

/** The part of a /memory line after the command name. The value is the full rest of the line. */
function parseMemory(rest: string): Command {
  if (!rest) return { kind: "memory" };
  const [action = "", subject, ...value] = rest.split(/\s+/);
  if (action === "set") {
    return subject && value.length ? { kind: "memory", action, subject, value: value.join(" ") } : { kind: "memory", error: MEMORY_USAGE };
  }
  if (action === "forget" || action === "history") {
    return subject && !value.length ? { kind: "memory", action, subject } : { kind: "memory", error: MEMORY_USAGE };
  }
  return { kind: "memory", error: MEMORY_USAGE };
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
