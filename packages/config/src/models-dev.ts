import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Context and pricing data from models.dev. The full file is about 6 MB; the cache keeps only what the picker
// and the context window lookup use.

export const CATALOG_URL = "https://models.dev/api.json";
export const CATALOG_PATH = join(homedir(), ".zeta", "cache", "models-dev.json");
export const CATALOG_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The context window of a model that is not in the config or the catalog. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;

/** Zeta provider ids whose models.dev entry has another id. Other providers use their own id. */
const CATALOG_IDS: Record<string, string> = { alibaba: "alibaba-token-plan" };

/** The models.dev provider id of a Zeta provider. */
export const catalogId = (provider: string) => CATALOG_IDS[provider] ?? provider;

/**
 * The context window of a model in tokens: the owner's value in config.contextWindows ("provider/model"),
 * else the catalog value, else DEFAULT_CONTEXT_WINDOW.
 */
export function contextWindow(o: { overrides?: Record<string, number>; catalog: Catalog; provider: string; model: string }): number {
  const own = o.overrides?.[`${o.provider}/${o.model}`];
  if (typeof own === "number" && own > 0) return own;
  return o.catalog[catalogId(o.provider)]?.models[o.model]?.context ?? DEFAULT_CONTEXT_WINDOW;
}

export interface RoleChoice<E> {
  provider: string;
  /** Undefined = the provider default. */
  model?: string;
  effort?: E;
}

/**
 * The model that compacts history (03): the smol model, but the default model when the smol model's
 * context window is smaller (the old history must fit). window gets the provider and the model,
 * undefined for the provider default.
 */
export function compactRole<E>(main: RoleChoice<E>, smol: RoleChoice<E>, window: (provider: string, model: string | undefined) => number): { role: RoleChoice<E>; fallback: boolean } {
  if (window(smol.provider, smol.model) < window(main.provider, main.model)) return { role: main, fallback: true };
  return { role: smol, fallback: false };
}

/** USD per 1M tokens. */
export interface Price {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface CatalogModel {
  name: string;
  context?: number;
  output?: number;
  cost?: Price;
  /** A higher price above a context size. */
  tiers?: (Price & { above: number })[];
}

export interface CatalogProvider {
  name: string;
  models: Record<string, CatalogModel>;
}

export type Catalog = Record<string, CatalogProvider>;

interface CacheFile {
  fetchedAt: number;
  providers: Catalog;
}

type Raw = Record<string, any>;

const price = (c: Raw | undefined): Price | undefined =>
  c && { input: c.input, output: c.output, cacheRead: c.cache_read, cacheWrite: c.cache_write };

export function trimCatalog(raw: Raw): Catalog {
  const out: Catalog = {};
  for (const [id, p] of Object.entries(raw)) {
    if (typeof p !== "object" || p === null || typeof p.models !== "object") continue;
    const models: Record<string, CatalogModel> = {};
    for (const [mid, m] of Object.entries<Raw>(p.models)) {
      const tiers = Array.isArray(m.cost?.tiers)
        ? m.cost.tiers.filter((t: Raw) => t.tier?.type === "context").map((t: Raw) => ({ ...price(t), above: t.tier.size }))
        : [];
      models[mid] = {
        name: m.name ?? mid,
        context: m.limit?.context,
        output: m.limit?.output,
        cost: price(m.cost),
        ...(tiers.length ? { tiers } : {}),
      };
    }
    out[id] = { name: p.name ?? id, models };
  }
  return out;
}

function readCache(path: string): CacheFile | undefined {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    return typeof data?.fetchedAt === "number" && typeof data.providers === "object" ? data : undefined;
  } catch {
    return undefined;
  }
}

/** The cached catalog, fetched again when older than 7 days. A failed fetch uses the old cache, or an empty catalog. */
export async function loadCatalog(
  o: { path?: string; now?: number; fetchFn?: typeof fetch } = {},
): Promise<Catalog> {
  const path = o.path ?? CATALOG_PATH;
  const now = o.now ?? Date.now();
  const cached = readCache(path);
  if (cached && now - cached.fetchedAt < CATALOG_TTL_MS) return cached.providers;
  try {
    const res = await (o.fetchFn ?? fetch)(CATALOG_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const providers = trimCatalog((await res.json()) as Raw);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ fetchedAt: now, providers } satisfies CacheFile));
    return providers;
  } catch {
    return cached?.providers ?? {};
  }
}
