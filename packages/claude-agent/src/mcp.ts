import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { windowOutput, type OutputStore, type Session, type ToolRegistry, type ToolSpec } from "@zeta/core";
import * as z from "zod";

export const MCP_SERVER = "zeta";
export const MCP_PREFIX = `mcp__${MCP_SERVER}__`;

function shapeOf(spec: ToolSpec): z.ZodRawShape {
  if (spec.args instanceof z.ZodObject) return spec.args.shape;
  throw new Error(`Tool ${spec.name}: args must be a z.object() to run under the Agent SDK`);
}

/** Exposes Zeta tools to the Agent SDK as an in-process MCP server. Policy runs in the PreToolUse hook. */
export function zetaMcpServer(registry: ToolRegistry, session: Session, outputs: OutputStore) {
  return createSdkMcpServer({
    name: MCP_SERVER,
    version: "0.0.0",
    tools: registry.all().map((spec) =>
      tool(spec.name, spec.description, shapeOf(spec), async (raw) => {
        const ctx = { cwd: session.cwd, mode: session.mode, prefs: session.prefs };
        const parsed = registry.parse(spec, raw, ctx);
        if (!parsed.ok) return { content: [{ type: "text" as const, text: parsed.error }], isError: true };
        const out = await spec.run(parsed.args, ctx);
        if (spec.untrustedOutput) session.guarded = true;
        return {
          content: [{ type: "text" as const, text: windowOutput(out.text, spec.output, outputs) }],
          isError: out.isError ?? false,
        };
      }),
    ),
  });
}
