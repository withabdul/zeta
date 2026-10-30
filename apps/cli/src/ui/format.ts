import type { ApprovalRequest, Mode, TurnResult } from "@zeta/core";

export const MODES: Mode[] = ["chat", "assistant", "coding-discovery", "coding-edit", "background"];

export type Command =
  | { kind: "prompt"; text: string }
  | { kind: "mode"; mode?: Mode; error?: string }
  | { kind: "model"; model?: string }
  | { kind: "effort"; effort?: string }
  | { kind: "queue"; text?: string }
  | { kind: "steer"; on?: boolean; error?: string }
  | { kind: "memory"; error?: string; action?: undefined }
  | { kind: "memory"; action: "set"; subject: string; value: string }
  | { kind: "memory"; action: "forget" | "history"; subject: string }
  | { kind: "memory"; action: "auto"; on?: boolean }
  | { kind: "memory"; action: "accept" | "reject"; n: number }
  | { kind: "memory"; action: "review" | "export" | "import" | "help" }
  | { kind: "new" }
  | { kind: "compact" }
  | { kind: "skills" }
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
    case "compact":
    case "skills":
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

export const MEMORY_USAGE = [
  "/memory                        list current facts",
  "/memory set <subject> <value>  save a fact as your word",
  "/memory forget <subject>       forget a fact",
  "/memory history <subject>      old and current values",
  "/memory review                 suggestions from the memory writer",
  "/memory accept|reject <n>      accept or reject suggestion n",
  "/memory auto [on|off]          memory writer after each turn (smol model)",
  "/memory export|import          ~/.zeta/USER.md and MEMORY.md",
].join("\n");

/** The part of a /memory line after the command name. The value of set is the full rest of the line. */
function parseMemory(rest: string): Command {
  if (!rest) return { kind: "memory" };
  const [action = "", arg, ...more] = rest.split(/\s+/);
  const bad: Command = { kind: "memory", error: MEMORY_USAGE };
  switch (action) {
    case "set":
      return arg && more.length ? { kind: "memory", action, subject: arg, value: more.join(" ") } : bad;
    case "forget":
    case "history":
      return arg && !more.length ? { kind: "memory", action, subject: arg } : bad;
    case "auto":
      if (arg === undefined) return { kind: "memory", action };
      return (arg === "on" || arg === "off") && !more.length ? { kind: "memory", action, on: arg === "on" } : bad;
    case "accept":
    case "reject": {
      const n = Number(arg);
      return Number.isInteger(n) && n >= 1 && !more.length ? { kind: "memory", action, n } : bad;
    }
    case "review":
    case "export":
    case "import":
    case "help":
      return arg === undefined ? { kind: "memory", action } : bad;
  }
  return bad;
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

/** context: the size of the last request (Zeta engine), for example "82K / 1M tokens (8%)". */
export function resultLine(r: TurnResult, totalUsd: number, guarded: boolean, context?: string): string {
  const parts = [r.status, `${r.steps} steps`, usd(r.costUsd), `total ${usd(totalUsd)}`];
  if (context) parts.push(context);
  if (r.reason) parts.push(r.reason);
  if (guarded) parts.push("guarded");
  return `[${parts.join(" · ")}]`;
}
