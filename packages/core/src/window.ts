import type { OutputPolicy } from "./tools";

/** Keeps full tool outputs so the model can read more by handle (03). In memory for now; files later. */
export class OutputStore {
  private readonly outputs = new Map<string, string>();
  private n = 0;

  save(text: string): string {
    const handle = `out_${(++this.n).toString(36)}`;
    this.outputs.set(handle, text);
    return handle;
  }

  read(handle: string, start: number, end: number): string | undefined {
    const text = this.outputs.get(handle);
    if (text === undefined) return undefined;
    return text.split("\n").slice(Math.max(0, start - 1), end).join("\n");
  }
}

export function windowOutput(text: string, policy: OutputPolicy, store: OutputStore): string {
  const lines = text.split("\n");
  if (lines.length <= policy.maxLines) return text;

  const handle = store.save(text);
  const header = `(${lines.length} lines, full output: ${handle})`;
  const hint = `Use read_output("${handle}", start, end) to see more.`;

  if (policy.keep === "head") {
    return [header, ...lines.slice(0, policy.maxLines), "...", hint].join("\n");
  }
  if (policy.keep === "tail") {
    return [header, "...", ...lines.slice(-policy.maxLines), hint].join("\n");
  }
  const head = Math.floor(policy.maxLines / 3);
  const tail = policy.maxLines - head;
  return [
    header,
    `--- head (${head} lines) ---`,
    ...lines.slice(0, head),
    `--- tail (${tail} lines) ---`,
    ...lines.slice(-tail),
    hint,
  ].join("\n");
}
