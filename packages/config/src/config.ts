import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Owner settings that the CLI and the daemon keep between runs (~/.zeta/config.json).

export interface CliConfig {
  /** Provider id, for example "anthropic". */
  provider?: string;
  /** Undefined = the provider's default model. */
  model?: string;
  /** Effort per model, keyed "provider/model". A missing key = the model default. */
  efforts?: Record<string, string>;
  /** Messages typed while the agent works go in after its next tool call. Undefined = on. */
  steer?: boolean;
  /** Models of the other roles. provider and model above are the default role. A missing role uses the default model. */
  roles?: { smol?: RoleModel; vision?: RoleModel };
  /** The memory writer runs after each turn with the smol model. Undefined = off. */
  memoryAuto?: boolean;
  /** Telegram channel of the daemon (06, D10). The bot token is in the keys file as "telegram". */
  telegram?: TelegramConfig;
}

export interface TelegramConfig {
  /** Telegram user ID of the owner. Only the owner can approve actions. */
  owner: number;
  /** User IDs of allowed senders (D2). They chat without file, shell or memory tools. */
  allow?: number[];
  /** Work folder of Telegram sessions. Undefined = the home folder. */
  cwd?: string;
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const isEffort = (v: string): v is Effort => (EFFORTS as readonly string[]).includes(v);

/** Key for the saved effort of one model, "provider/model". */
export const effortKey = (provider: string, model: string | undefined) => `${provider}/${model ?? "default"}`;

export interface RoleModel {
  provider: string;
  /** "default" = the provider's default model. */
  model: string;
}

export const CONFIG_PATH = join(homedir(), ".zeta", "config.json");
/** Memory store (04), one for all projects. */
export const MEMORY_PATH = join(homedir(), ".zeta", "memory.db");
/** Gateway sessions of the daemon (06). */
export const GATEWAY_PATH = join(homedir(), ".zeta", "gateway.db");

export function loadConfig(path = CONFIG_PATH): CliConfig {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    return typeof data === "object" && data !== null ? data : {};
  } catch {
    return {};
  }
}

/** Merges the change into the file, so keys this version does not know stay. */
export function saveConfig(change: CliConfig, path = CONFIG_PATH): void {
  const next = { ...loadConfig(path), ...change };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * The saved model and effort of a role, for a process without the /model picker (the daemon).
 * Undefined model = the provider default. An unset role uses the default role.
 */
export function savedRole(config: CliConfig, role: "default" | "smol" | "vision"): { provider: string; model?: string; effort?: Effort } {
  const own = role === "default" ? undefined : config.roles?.[role];
  const provider = own?.provider ?? config.provider ?? "anthropic";
  const model = own ? (own.model === "default" ? undefined : own.model) : config.model;
  const saved = config.efforts?.[effortKey(provider, model)];
  return { provider, model, effort: saved && isEffort(saved) ? saved : undefined };
}
