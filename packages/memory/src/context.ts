import type { ContextBlock } from "@zeta/core";
import type { MemoryStore } from "./store";

// Profile block (04): profile and preferences in the per-turn context, after the cache breakpoint.

/** About 150 tokens. */
export const PROFILE_MAX_CHARS = 600;

export function profileBlock(store: MemoryStore, maxChars = PROFILE_MAX_CHARS): ContextBlock | undefined {
  const facts = [...store.current(undefined, "profile"), ...store.current(undefined, "preference")];
  if (!facts.length) return undefined;
  const lines: string[] = [];
  let size = 0;
  for (const f of facts) {
    // A fact that is not the owner's word can come from untrusted content (05): mark it.
    const line = `${f.subject}: ${f.value}${f.source === "owner_said" ? "" : " (inferred)"}`;
    if (size + line.length > maxChars) {
      lines.push(`(${facts.length - lines.length} more: use memory_search)`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return { label: "memory", text: lines.join("\n") };
}

/** The owner's current preferences as a map, for Session.prefs (preference binding, 04). Inferred ones do not bind tools. */
export function preferenceMap(store: MemoryStore): Map<string, string> {
  const owned = store.current(undefined, "preference").filter((f) => f.source === "owner_said");
  return new Map(owned.map((f) => [f.subject, f.value]));
}
