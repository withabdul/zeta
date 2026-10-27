import type { CanUseTool, HookCallback } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalRequest, Decision, PolicyEngine, Session, ToolRegistry, ToolSpec } from "@zeta/core";
import { builtinSpec } from "./builtin";
import { MCP_PREFIX } from "./mcp";

export interface BridgeDeps {
  policy: PolicyEngine;
  registry: ToolRegistry;
  approve: (req: ApprovalRequest) => Promise<boolean>;
}

/** Zeta policy decision for one SDK tool call (built-in or mcp__zeta__*). Asks the owner when the policy says so. */
export async function checkTool(
  deps: BridgeDeps,
  session: Session,
  toolName: string,
  input: unknown,
): Promise<{ allow: boolean; reason?: string }> {
  let spec: ToolSpec;
  let args: unknown = input;
  if (toolName.startsWith(MCP_PREFIX)) {
    const zetaSpec = deps.registry.get(toolName.slice(MCP_PREFIX.length));
    if (!zetaSpec) return { allow: false, reason: `unknown_tool: ${toolName}` };
    const parsed = deps.registry.parse(zetaSpec, input, session.toolContext());
    // Invalid args: let the handler return the validation error to the model.
    if (!parsed.ok) return { allow: true };
    spec = zetaSpec;
    args = parsed.args;
  } else {
    spec = builtinSpec(toolName);
  }

  const d: Decision = deps.policy.check(spec, args, { mode: session.mode, guarded: session.guarded, cwd: session.cwd, sender: session.trust });
  if (d.kind === "allow") return { allow: true };
  if (d.kind === "deny") return { allow: false, reason: `denied: ${d.reason}` };
  const ok = await deps.approve({ sessionId: session.id, tool: spec.name, args, reason: d.reason, guarded: session.guarded, origin: session.origin });
  return ok ? { allow: true } : { allow: false, reason: `denied_by_owner: ${d.reason}` };
}

/**
 * Runs Zeta policy for every SDK tool call (05).
 * PreToolUse runs for every call, so it is the main check. canUseTool is a second gate:
 * Claude Code calls it only for calls it has not approved, and it reuses the hook's result.
 */
export function policyBridge(deps: BridgeDeps, session: Session) {
  const approved = new Set<string>();

  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const r = await checkTool(deps, session, input.tool_name, input.tool_input);
    if (r.allow) approved.add(input.tool_use_id);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: r.allow ? "allow" : "deny",
        ...(r.reason ? { permissionDecisionReason: r.reason } : {}),
      },
    };
  };

  const postToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    if (!input.tool_name.startsWith(MCP_PREFIX) && builtinSpec(input.tool_name).untrustedOutput) session.guarded = true;
    return {};
  };

  const canUseTool: CanUseTool = async (toolName, input, { toolUseID }) => {
    if (approved.has(toolUseID)) return { behavior: "allow", updatedInput: input };
    const r = await checkTool(deps, session, toolName, input);
    return r.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: r.reason ?? "denied" };
  };

  return { preToolUse, postToolUse, canUseTool };
}
