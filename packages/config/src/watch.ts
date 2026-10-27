import { watch } from "node:fs";
import { basename, dirname } from "node:path";
import { CONFIG_PATH, readConfig, type CliConfig } from "./config";

// Watches ~/.zeta/config.json while Zeta runs (daemon and CLI), so a change applies without a restart.

/** An editor can write a file in more than one step: wait until the writes stop. */
export const CONFIG_DEBOUNCE_MS = 300;

export interface ConfigWatchOptions {
  path?: string;
  /** The file has new valid content. */
  onChange: (config: CliConfig) => void;
  /** The file is not valid. Called one time per error, not on each save while the file stays bad. */
  onError: (message: string) => void;
}

export interface ConfigWatch {
  close(): void;
}

/** Watches the folder, not the file: an editor can replace the file, and a watch on the old file then stops. Throws when the folder cannot be watched. */
export function watchConfig(o: ConfigWatchOptions): ConfigWatch {
  const file = o.path ?? CONFIG_PATH;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastError: string | undefined;
  const reload = () => {
    let config: CliConfig;
    try {
      config = readConfig(file);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (error !== lastError) o.onError(error);
      lastError = error;
      return;
    }
    lastError = undefined;
    o.onChange(config);
  };
  const watcher = watch(dirname(file), (_event, name) => {
    if (name && basename(String(name)) !== basename(file)) return;
    clearTimeout(timer);
    timer = setTimeout(reload, CONFIG_DEBOUNCE_MS);
  });
  return {
    close() {
      clearTimeout(timer);
      watcher.close();
    },
  };
}
