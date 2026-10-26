import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Owner settings that the CLI keeps between runs (~/.zeta/config.json).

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
}

export interface RoleModel {
  provider: string;
  /** "default" = the provider's default model. */
  model: string;
}

export const CONFIG_PATH = join(homedir(), ".zeta", "config.json");
/** Memory store (04), one for all projects. */
export const MEMORY_PATH = join(homedir(), ".zeta", "memory.db");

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
