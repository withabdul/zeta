import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";
import type { AgentSdkEngine } from "@zeta/claude-agent";

// Model providers for /model. Anthropic runs on the Agent SDK engine; other providers come with their own engines.

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const isEffort = (v: string): v is Effort => (EFFORTS as readonly string[]).includes(v);

/** The supported level nearest to the wanted one (the lower one on a tie), or undefined when the model has no effort levels. */
export function closestEffort(wanted: Effort, supported: readonly Effort[]): Effort | undefined {
  const rank = (e: Effort) => EFFORTS.indexOf(e);
  const dist = (e: Effort) => Math.abs(rank(e) - rank(wanted));
  return [...supported].sort((x, y) => dist(x) - dist(y) || rank(x) - rank(y))[0];
}

/** Kinds of work, each with its own model (D9). An unset role uses the default model. */
export const ROLES = ["default", "smol", "vision"] as const;
export type ModelRole = (typeof ROLES)[number];

export const ROLE_INFO: Record<ModelRole, string> = {
  default: "the main agent",
  smol: "small background work: memory writer",
  vision: "image input",
};

/** Key for the saved effort of one model, "provider/model". */
export const effortKey = (provider: string, model: string | undefined) => `${provider}/${model ?? "default"}`;

export interface ProviderModel {
  /** What the engine takes, for example "sonnet". */
  value: string;
  label: string;
  description?: string;
  /** Full model id, the key into the models.dev catalog. */
  id: string;
  effort?: Effort[];
  thinking?: boolean;
  fast?: boolean;
}

export type ProviderState =
  | { kind: "ready"; models: ProviderModel[]; /** How the provider signs in, for the info panel. */ auth: string }
  | { kind: "no-key" };

export interface Provider {
  /** Also the key in keys.json and in the models.dev catalog. */
  id: string;
  name: string;
  keyEnv: string;
  keyUrl: string;
  load(): Promise<ProviderState>;
  /** Error text, or undefined when the key works. */
  checkKey(key: string): Promise<string | undefined>;
  /** Uses the key from now on (undefined = remove it). */
  setKey(key: string | undefined): void;
}

/** True when Claude Code has a login or a key of its own. */
export function signedIn(a: AccountInfo): boolean {
  if (a.apiProvider && a.apiProvider !== "firstParty") return true; // Bedrock, Vertex and others sign in outside Claude Code.
  return Boolean(a.email || a.subscriptionType || (a.apiKeySource && a.apiKeySource !== "none"));
}

export function anthropicProvider(
  engine: AgentSdkEngine,
  cwd: () => string,
  o: { key?: string; fetchFn?: typeof fetch } = {},
): Provider {
  let key = o.key;
  return {
    id: "anthropic",
    name: "Anthropic",
    keyEnv: "ANTHROPIC_API_KEY",
    keyUrl: "platform.claude.com/settings/keys",

    async load() {
      const { models, account } = await engine.inspect(cwd());
      const auth = process.env.ANTHROPIC_API_KEY
        ? "ANTHROPIC_API_KEY"
        : key
          ? "stored key"
          : signedIn(account)
            ? `login${account.email ? ` (${account.email})` : ""}`
            : undefined;
      if (!auth) return { kind: "no-key" };
      return {
        kind: "ready",
        auth,
        models: models.map((m) => ({
          value: m.value,
          label: m.displayName,
          description: m.description,
          id: m.resolvedModel ?? m.value,
          effort: m.supportedEffortLevels,
          thinking: m.supportsAdaptiveThinking,
          fast: m.supportsFastMode,
        })),
      };
    },

    async checkKey(k) {
      try {
        const res = await (o.fetchFn ?? fetch)("https://api.anthropic.com/v1/models?limit=1", {
          headers: { "x-api-key": k, "anthropic-version": "2023-06-01" },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) return undefined;
        return res.status === 401 ? "key rejected (401)" : `check failed (HTTP ${res.status})`;
      } catch (e) {
        return `check failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    },

    setKey(k) {
      key = k;
      engine.setApiKey(k);
    },
  };
}
