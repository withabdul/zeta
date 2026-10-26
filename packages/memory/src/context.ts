import type { ContextBlock } from "@zeta/core";
import type { Fact, MemoryStore } from "./store";

// Memory block (04, read path) in the per-turn context, after the cache breakpoint:
// profile and preferences every turn, then facts and episodes that match words of the owner's message.

/** About 250 tokens for the whole block. */
export const MEMORY_MAX_CHARS = 1000;
const TARGETED_FACTS = 5;
const TARGETED_EPISODES = 3;

// A fact that is not the owner's word can come from untrusted content (05): mark it.
const factLine = (f: Fact) => `${f.subject}: ${f.value}${f.source === "owner_said" ? "" : " (inferred)"}`;

export function memoryBlock(store: MemoryStore, ownerText = "", maxChars = MEMORY_MAX_CHARS): ContextBlock | undefined {
  const profile = [...store.current(undefined, "profile"), ...store.current(undefined, "preference")];
  const found = ownerText ? store.search(ownerText, undefined, TARGETED_FACTS + profile.length) : { facts: [], episodes: [] };
  const related = found.facts.filter((f) => f.kind !== "profile" && f.kind !== "preference").slice(0, TARGETED_FACTS);
  const episodes = found.episodes.slice(0, TARGETED_EPISODES);

  const lines = [
    ...profile.map(factLine),
    ...(related.length ? ["related:", ...related.map(factLine)] : []),
    ...(episodes.length ? ["past episodes:", ...episodes.map((e) => `${e.at.slice(0, 10)}: ${e.summary}`)] : []),
  ];
  if (!lines.length) return undefined;

  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length > maxChars) {
      kept.push("(more: use memory_search)");
      break;
    }
    kept.push(line);
    size += line.length + 1;
  }
  return { label: "memory", text: kept.join("\n") };
}

/** The owner's current preferences as a map, for Session.prefs (preference binding, 04). Inferred ones do not bind tools. */
export function preferenceMap(store: MemoryStore): Map<string, string> {
  const owned = store.current(undefined, "preference").filter((f) => f.source === "owner_said");
  return new Map(owned.map((f) => [f.subject, f.value]));
}
