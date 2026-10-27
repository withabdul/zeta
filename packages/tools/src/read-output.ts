import type { Mode, OutputStore, ToolSpec } from "@zeta/core";
import * as z from "zod";

// read_output (02, 03): reads lines of a full tool output that was cut, by its handle.

const ALL: Mode[] = ["chat", "assistant", "coding-discovery", "coding-edit", "background"];
const RANGE_MAX = 500;

const args = z.object({
  handle: z.string().describe('The handle from the cut output, for example "out_1"'),
  start: z.number().int().min(1).describe("The first line (1-based)"),
  end: z.number().int().min(1).describe(`The last line. At most ${RANGE_MAX} lines in one call`),
});

export function readOutputTool(store: OutputStore): ToolSpec<z.infer<typeof args>> {
  return {
    name: "read_output",
    description: "Read lines of a long tool output that was cut. The cut output names its handle.",
    args,
    risk: "read",
    modes: ALL,
    output: { maxLines: RANGE_MAX + 5, keep: "head" },
    async run(a) {
      if (a.end < a.start) return { text: "end must not be before start.", isError: true };
      const text = store.read(a.handle, a.start, Math.min(a.end, a.start + RANGE_MAX - 1));
      if (text === undefined) return { text: `Unknown handle: ${a.handle}`, isError: true };
      return { text: text || "(no lines in this range)" };
    },
  };
}
