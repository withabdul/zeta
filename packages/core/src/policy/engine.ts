import type { ToolSpec } from "../tools";
import type { Mode, Trust } from "../types";
import { ProtectedRules } from "./protected";
import { splitShell } from "./shell";

export type Decision = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; reason: string };

export interface PolicyContext {
  mode: Mode;
  guarded: boolean;
  cwd: string;
  /** Sender of the session. Undefined = the owner. */
  sender?: Trust;
}

/** Owner rules, data not prompt text (05). First match wins. */
export interface PolicyRule {
  tool: string; // name or "*"
  match?: Record<string, string>; // arg name -> regex
  when?: { guarded?: boolean };
  decision: Decision["kind"];
}

const READ_ONLY_SHELL = /^(git (status|diff|log|show)|ls|dir|pwd|cat|type|head|tail|rg|grep|echo|bun test|npm test)(\s|$)/i;

export class PolicyEngine {
  constructor(
    private readonly rules: PolicyRule[] = [],
    private readonly protectedRules = new ProtectedRules(),
  ) {}

  check(spec: ToolSpec, args: unknown, ctx: PolicyContext): Decision {
    // 1. Mask, do not remove (02).
    if (!spec.modes.includes(ctx.mode)) {
      return { kind: "deny", reason: `tool_not_available_in_mode: ${ctx.mode}` };
    }

    // Senders other than the owner cannot do external or destructive actions (05). Approval cannot change this.
    if (ctx.sender && ctx.sender !== "owner" && (spec.risk === "external" || spec.risk === "destructive")) {
      return { kind: "deny", reason: `sender_not_owner: ${spec.risk} action` };
    }

    // 2. Hard deny and always-approval actions (D4). Owner rules cannot override these.
    const command = spec.shellCommand?.(args);
    const parts = command === undefined ? [] : splitShell(command);
    for (const part of parts) {
      if (this.protectedRules.isDenied(part)) return { kind: "deny", reason: `blocked command: ${part}` };
    }
    for (const part of parts) {
      if (this.protectedRules.isDeploy(part)) return { kind: "ask", reason: `deploy: ${part}` };
      const mass = this.protectedRules.massDelete(part, ctx.cwd);
      if (mass) return { kind: "ask", reason: `${mass}: ${part}` };
      const secrets = this.protectedRules.secretRefs(part, ctx.cwd);
      if (secrets.length) return { kind: "ask", reason: `secret file: ${secrets.join(", ")}` };
      const owned = this.protectedRules.ownerFileRefs(part, ctx.cwd);
      if (owned.length) return { kind: "ask", reason: `Zeta settings file: ${owned.join(", ")}` };
    }
    for (const p of spec.paths?.(args) ?? []) {
      if (this.protectedRules.isSecretPath(p, ctx.cwd)) return { kind: "ask", reason: `secret file: ${p}` };
      // The settings hold the owner and the allowed senders (05): injected text must not change them.
      if (spec.risk !== "read" && this.protectedRules.isOwnerFile(p, ctx.cwd)) return { kind: "ask", reason: `Zeta settings file: ${p}` };
    }

    // 3. Guarded mode (05).
    if (ctx.guarded) {
      if (spec.risk === "external" || spec.risk === "destructive") {
        return { kind: "ask", reason: `guarded mode: ${spec.risk} action after untrusted content` };
      }
      if (parts.some((p) => !READ_ONLY_SHELL.test(p))) {
        return { kind: "ask", reason: "guarded mode: shell command outside the read-only list" };
      }
    }

    // 4. Owner rules.
    for (const rule of this.rules) {
      if (matches(rule, spec.name, args, ctx)) {
        return rule.decision === "allow"
          ? { kind: "allow" }
          : { kind: rule.decision, reason: `rule: ${rule.tool}` };
      }
    }

    // 5. Default by risk.
    if (spec.risk === "external" || spec.risk === "destructive") {
      return { kind: "ask", reason: `default: ${spec.risk}` };
    }
    return { kind: "allow" };
  }
}

function matches(rule: PolicyRule, tool: string, args: unknown, ctx: PolicyContext): boolean {
  if (rule.tool !== "*" && rule.tool !== tool) return false;
  if (rule.when?.guarded !== undefined && rule.when.guarded !== ctx.guarded) return false;
  for (const [key, pattern] of Object.entries(rule.match ?? {})) {
    const value = (args as Record<string, unknown> | null)?.[key];
    if (typeof value !== "string" || !new RegExp(pattern).test(value)) return false;
  }
  return true;
}
