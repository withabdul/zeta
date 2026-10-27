import { loadConfig, loadKeys } from "@zeta/config";
import { Daemon } from "./daemon";
import { SUPERVISED_ENV } from "./supervise";

export { runSupervisor } from "./supervise";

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
    // systemd sets INVOCATION_ID for each service run: then an exit makes it start the daemon again (Restart=always).
    // `zeta daemon --supervise` sets SUPERVISED_ENV and does the same.
    const supervised = Boolean(process.env.INVOCATION_ID || process.env[SUPERVISED_ENV]);
    daemon = new Daemon({
      config: loadConfig(),
      keys: loadKeys(),
      log,
      // No polling = no messages: stop, so the owner sees it, and do not run on with no channel.
      onFatal: () => void shutdown(1),
      restart: supervised ? () => void shutdown(0) : undefined,
    });
  } catch (e) {
    console.error(`zeta daemon: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await daemon.start();
}
