import { loadConfig, loadKeys } from "@zeta/config";
import { Daemon } from "./daemon";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** Starts the daemon and runs until SIGINT or SIGTERM. Used by `bun run daemon` and `zeta daemon`. */
export async function runDaemon() {
  let daemon: Daemon;
  let stopping = false;
  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    log("stopping");
    await daemon.stop();
    process.exit(code);
  }

  try {
    // No polling = no messages: stop, so the owner sees it, and do not run on with no channel.
    daemon = new Daemon({ config: loadConfig(), keys: loadKeys(), log, onFatal: () => void shutdown(1) });
  } catch (e) {
    console.error(`zeta daemon: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await daemon.start();
}
