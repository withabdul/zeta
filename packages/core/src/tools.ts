import * as z from "zod";
import type { Mode, Risk, ToolDef } from "./types";

export interface OutputPolicy {
  maxLines: number;
  keep: "head" | "tail" | "head+tail";
}

export interface ToolContext {
  cwd: string;
  mode: Mode;
  prefs: ReadonlyMap<string, string>;
  /** Untrusted content is in the context (05). */
  guarded: boolean;
  /** Where the session's replies go: a gateway session key. Undefined = the owner's primary channel. */
  origin?: string;
}

export interface ToolOutput {
  text: string;
  isError?: boolean;
}

export interface ToolSpec<A = any> {
  name: string;
  description: string;
  args: z.ZodType<A>;
  risk: Risk;
  /** Modes where the tool is allowed. Other modes get a mask error, the tool list stays the same. */
  modes: Mode[];
  output: OutputPolicy;
  /** Output is external content: the session enters guarded mode (05). */
  untrustedOutput?: boolean;
  /** Preference binding (04): defaults that the model's args override. */
  defaults?: (ctx: ToolContext) => Partial<A>;
  /** For shell tools: the command line, so the policy can parse it. */
  shellCommand?: (args: A) => string;
  /** For file tools: paths the call reads or changes. */
  paths?: (args: A) => string[];
  run(args: A, ctx: ToolContext): Promise<ToolOutput>;
}

export type ParseResult<A> = { ok: true; args: A } | { ok: false; error: string };

export class ToolRegistry {
  private readonly specs = new Map<string, ToolSpec>();
  private cachedDefs: ToolDef[] | undefined;

  register(spec: ToolSpec): this {
    if (this.cachedDefs) throw new Error("ToolRegistry: tool list is frozen after defs() (prompt cache rule)");
    if (this.specs.has(spec.name)) throw new Error(`ToolRegistry: duplicate tool ${spec.name}`);
    this.specs.set(spec.name, spec);
    return this;
  }

  get(name: string): ToolSpec | undefined {
    return this.specs.get(name);
  }

  all(): ToolSpec[] {
    return [...this.specs.values()];
  }

  /** Full fixed tool list. Same array every call, so the cached prefix stays byte-identical. */
  defs(): ToolDef[] {
    this.cachedDefs ??= [...this.specs.values()].map((s) => ({
      name: s.name,
      description: s.description,
      inputSchema: z.toJSONSchema(s.args) as Record<string, unknown>,
    }));
    return this.cachedDefs;
  }

  parse<A>(spec: ToolSpec<A>, raw: unknown, ctx: ToolContext): ParseResult<A> {
    const base = spec.defaults?.(ctx) ?? {};
    const input = raw && typeof raw === "object" ? { ...base, ...raw } : raw;
    const r = spec.args.safeParse(input);
    if (r.success) return { ok: true, args: r.data };
    const issues = r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    return { ok: false, error: `invalid_args: ${issues.join("; ")}. Fix the arguments and call again.` };
  }
}
