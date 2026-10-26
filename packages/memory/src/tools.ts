import type { Mode, ToolSpec } from "@zeta/core";
import * as z from "zod";
import { checkSubject, type Fact, type MemoryStore } from "./store";

// Memory tools (02, 04). The model adds new facts freely. A change or delete of a fact that
// exists needs the owner: those tools have risk "destructive", so the policy asks (05).

const ALL: Mode[] = ["chat", "assistant", "coding-discovery", "coding-edit", "background"];
const SEARCH_LIMIT = 10;

const subject = z
  .string()
  .describe('Canonical key: lowercase, dotted. "profile.*" for stable owner facts (profile.timezone), "pref.*" for behavior rules (pref.reply_language), "note.*" for other facts.');
const value = z.string().min(1).describe("The fact, short and complete, in English.");

const searchArgs = z.object({
  query: z.string().min(1).describe("Words to find in fact subjects, values and past episodes."),
  limit: z.number().int().min(1).max(SEARCH_LIMIT).optional(),
});
const writeArgs = z.object({ subject, value });
const subjectArgs = z.object({ subject });

/** Text for an error that the model can fix, or undefined when the subject is good. */
function badSubject(s: string): string | undefined {
  try {
    checkSubject(s);
  } catch (e) {
    return (e as Error).message;
  }
}

const factLine = (f: Fact) => `${f.subject} = ${f.value} (${f.source}, since ${f.validFrom.slice(0, 10)})`;

export function memoryTools(store: MemoryStore): ToolSpec[] {
  const search: ToolSpec<z.infer<typeof searchArgs>> = {
    name: "memory_search",
    description: "Search the owner's long-term memory: current facts and past episodes. The <memory> block already has the profile and preferences; use this for other facts.",
    args: searchArgs,
    risk: "read",
    modes: ALL,
    output: { maxLines: 40, keep: "head" },
    async run(a) {
      const r = store.search(a.query, undefined, a.limit ?? 5);
      if (!r.facts.length && !r.episodes.length) return { text: "No memory found" };
      const lines = [...r.facts.map(factLine), ...r.episodes.map((e) => `episode ${e.at.slice(0, 10)}: ${e.summary}`)];
      return { text: lines.join("\n") };
    },
  };

  const write: ToolSpec<z.infer<typeof writeArgs>> = {
    name: "memory_write",
    description: "Save a new fact about the owner, when the owner asks you to remember it or states a lasting fact. It does not change a fact that exists: use memory_replace for that.",
    args: writeArgs,
    risk: "write-local",
    modes: ALL,
    output: { maxLines: 5, keep: "head" },
    async run(a, ctx) {
      const bad = badSubject(a.subject);
      if (bad) return { text: bad, isError: true };
      const old = store.get(a.subject);
      if (old && old.value !== a.value.trim()) {
        return { text: `${a.subject} has the value "${old.value}". To change it, call memory_replace (the owner must approve).`, isError: true };
      }
      // Untrusted content is in the context: the fact may come from it, so it is not the owner's word (04, 05).
      const r = store.write({ subject: a.subject, value: a.value, source: ctx.guarded ? "inferred" : "owner_said" });
      return { text: `${r.status}: ${factLine(r.fact)}` };
    },
  };

  const replace: ToolSpec<z.infer<typeof writeArgs>> = {
    name: "memory_replace",
    description: "Change the value of a fact that exists, when the owner says it changed. The owner must approve. The old value stays in the history.",
    args: writeArgs,
    risk: "destructive",
    modes: ALL,
    output: { maxLines: 5, keep: "head" },
    async run(a) {
      const bad = badSubject(a.subject);
      if (bad) return { text: bad, isError: true };
      if (!store.get(a.subject)) return { text: `No current fact for ${a.subject}. Use memory_write.`, isError: true };
      // The owner approved this exact change, so it is the owner's word.
      const r = store.write({ subject: a.subject, value: a.value, source: "owner_said" });
      return { text: `${r.status}: ${factLine(r.fact)}` };
    },
  };

  const invalidate: ToolSpec<z.infer<typeof subjectArgs>> = {
    name: "memory_invalidate",
    description: "Forget a fact, when the owner asks you to forget it or says it is no longer true. The owner must approve. The old value stays in the history.",
    args: subjectArgs,
    risk: "destructive",
    modes: ALL,
    output: { maxLines: 5, keep: "head" },
    async run(a) {
      return store.invalidate(a.subject)
        ? { text: `forgot: ${a.subject}` }
        : { text: `No current fact for ${a.subject}`, isError: true };
    },
  };

  return [search, write, replace, invalidate];
}
