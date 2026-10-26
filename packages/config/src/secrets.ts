import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Provider API keys. ~/.zeta/secrets/** is a protected path (05), so the agent cannot read this file.

export const KEYS_PATH = join(homedir(), ".zeta", "secrets", "keys.json");

/** Keys by provider id. */
export function loadKeys(path = KEYS_PATH): Record<string, string> {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    return typeof data === "object" && data !== null ? data : {};
  } catch {
    return {};
  }
}

/** Stores the key, or removes it when key is undefined. */
export function saveKey(provider: string, key: string | undefined, path = KEYS_PATH): void {
  const keys = loadKeys(path);
  if (key) keys[provider] = key;
  else delete keys[provider];
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600); // writeFileSync keeps the mode of a file that exists.
}
