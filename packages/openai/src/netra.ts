import type { MediaSupport } from "@zeta/core";
import { OpenAiProvider, type OpenAiOptions, type TokenPrice } from "./openai";

// Netra (netra.sh): an OpenAI-compatible gateway, paid per token. The model list, prices and context sizes come
// from GET /v1/models, so new models show without a code change.

export const NETRA_ID = "netra";
export const NETRA_NAME = "Netra";
export const NETRA_KEY_ENV = "NETRA_API_KEY";
export const NETRA_KEY_URL = "app.netra.sh (API Keys)";
export const NETRA_BASE_URL = "https://api.netra.sh/v1";
export const NETRA_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * Values of `reasoning.effort` per model, low to high, from the Netra docs (2026-10). The model list does not
 * give them. "medium" is an alias of "high", so it is not offered. A model that is not here gets no effort.
 */
const NETRA_EFFORTS: Record<string, Effort[]> = {
  "deepseek/deepseek-v4.1-flash": ["low", "high", "max"],
};

export interface NetraModel {
  id: string;
  name: string;
  description?: string;
  /** Context window in tokens. */
  context?: number;
  /** Output limit in tokens. */
  output?: number;
  /** The model reads images. */
  vision: boolean;
  effort?: Effort[];
  price?: TokenPrice;
}

type Json = Record<string, any>;

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** The models of a GET /v1/models answer. Items without an id are not models. */
export function parseNetraModels(raw: unknown): NetraModel[] {
  const data = (raw as Json)?.data;
  if (!Array.isArray(data)) throw new Error(`${NETRA_NAME}: the model list has no data`);
  return data
    .filter((m: Json) => typeof m?.id === "string" && m.id)
    .map((m: Json) => {
      const p = m.pricing ?? {};
      const input = num(p.prompt);
      const output = num(p.completion);
      const reasons = Array.isArray(m.supported_parameters) && m.supported_parameters.includes("reasoning");
      return {
        id: m.id,
        name: typeof m.name === "string" && m.name ? m.name : m.id,
        ...(typeof m.description === "string" && m.description ? { description: m.description } : {}),
        ...(num(m.context_length) ? { context: num(m.context_length) } : {}),
        ...(num(m.top_provider?.max_completion_tokens) ? { output: num(m.top_provider.max_completion_tokens) } : {}),
        vision: Array.isArray(m.architecture?.input_modalities) && m.architecture.input_modalities.includes("image"),
        ...(reasons && NETRA_EFFORTS[m.id] ? { effort: NETRA_EFFORTS[m.id] } : {}),
        ...(input !== undefined && output !== undefined
          ? { price: { input, output, cachedInput: num(p.input_cache_read) ?? input } }
          : {}),
      };
    });
}

/**
 * The Netra model list, kept in memory. The engine asks for media, effort and price at each call, so these
 * read the last list and do not wait. load() gets the list again.
 */
export class NetraModels {
  models: NetraModel[] = [];
  private loading?: Promise<NetraModel[]>;

  constructor(private readonly o: { apiKey: () => string | undefined; fetchFn?: typeof fetch }) {}

  /** Gets the list. With a key the list has the models of the key's organization too. A failed load keeps the old list. */
  load(): Promise<NetraModel[]> {
    this.loading ??= (async () => {
      try {
        const key = this.o.apiKey();
        const res = await (this.o.fetchFn ?? fetch)(`${NETRA_BASE_URL}/models`, {
          headers: key ? { authorization: `Bearer ${key}` } : {},
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`${NETRA_NAME}: model list: HTTP ${res.status}`);
        this.models = parseNetraModels(await res.json());
        return this.models;
      } finally {
        this.loading = undefined;
      }
    })();
    return this.loading;
  }

  find = (id: string) => this.models.find((m) => m.id === id);

  accepts = (id: string): MediaSupport => ({ image: this.find(id)?.vision ?? false, video: false });

  efforts = (id: string): readonly string[] => this.find(id)?.effort ?? [];

  price = (id: string): TokenPrice | undefined => this.find(id)?.price;

  /** The list in the form of a models.dev provider entry (prices in USD per 1M tokens), for windows and the picker. */
  catalog() {
    const perM = (v: number) => Math.round(v * 1e6 * 1e6) / 1e6;
    return {
      name: NETRA_NAME,
      models: Object.fromEntries(
        this.models.map((m) => [
          m.id,
          {
            name: m.name,
            ...(m.context ? { context: m.context } : {}),
            ...(m.output ? { output: m.output } : {}),
            ...(m.price ? { cost: { input: perM(m.price.input), output: perM(m.price.output), cacheRead: perM(m.price.cachedInput) } } : {}),
          },
        ]),
      ),
    };
  }
}

/** The key from NETRA_API_KEY, else the stored key. */
export function netraKey(stored: () => string | undefined): () => string | undefined {
  return () => process.env[NETRA_KEY_ENV] || stored();
}

export function netraProvider(o: Omit<OpenAiOptions, "baseUrl" | "name" | "effortField" | "price"> & { models: NetraModels }): OpenAiProvider {
  const { models, ...rest } = o;
  // No output limit, as for Alibaba: the limit counts the thinking too. The model's own limit applies.
  return new OpenAiProvider({ ...rest, baseUrl: NETRA_BASE_URL, name: NETRA_NAME, sendMaxTokens: false, effortField: "reasoning", price: models.price });
}
