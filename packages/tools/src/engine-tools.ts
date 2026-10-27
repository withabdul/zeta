import type { OutputStore, ToolSpec } from "@zeta/core";
import { bashTool } from "./bash";
import { editTool, readTool, writeTool } from "./files";
import { grepTool } from "./grep";
import { readOutputTool } from "./read-output";
import { webFetchTool } from "./web-fetch";

/**
 * The tools that the Agent SDK gives its engine and the Zeta engine needs from Zeta: Read, Write, Edit, Grep, Bash,
 * WebFetch, and read_output for cut outputs (outputs is the store of the engine). No web search yet (ROADMAP).
 */
export function engineTools(outputs: OutputStore): ToolSpec[] {
  return [readTool, writeTool, editTool, grepTool, bashTool(), webFetchTool(), readOutputTool(outputs)];
}

/** The tools of allowed senders on the Zeta engine: the web only, as GUEST_TOOLS on the Agent SDK. */
export function guestTools(): ToolSpec[] {
  return [webFetchTool()];
}
