import { DAEMON_LOG_PATH, SUPERVISOR_PID_PATH } from "@zeta/config";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";

// `zeta daemon --supervise`: a small supervisor where there is no systemd (Windows).
// It starts the daemon as a child and starts it again after an exit: after /restart (code 0) and after a crash.

/** The daemon knows by this variable that an exit starts it again, so /restart is on. */
export const SUPERVISED_ENV = "ZETA_SUPERVISED";
/** Wait after a crash, so a daemon that cannot start does not run in a tight loop (same as RestartSec of the unit). */
export const CRASH_DELAY_MS = 10_000;
export const RESTART_DELAY_MS = 1_000;
/** A larger log moves to daemon.log.1 when the supervisor starts. */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;

export interface SupervisedChild {
  /** Resolves with the exit code. */
  exited: Promise<number>;
  kill(): void;
}

export interface SuperviseOptions {
  start: () => SupervisedChild;
  log: (line: string) => void;
  crashDelayMs?: number;
  restartDelayMs?: number;
  /** Test seam. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Supervisor {
  /** Stops the child; no new start. */
  stop(): Promise<void>;
  /** Resolves when the supervisor stops. */
  done: Promise<void>;
}

export function supervise(o: SuperviseOptions): Supervisor {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let stopped = false;
  let child: SupervisedChild | undefined;
  const done = (async () => {
    while (!stopped) {
      child = o.start();
      const code = await child.exited;
      child = undefined;
      if (stopped) break;
      const delay = code === 0 ? (o.restartDelayMs ?? RESTART_DELAY_MS) : (o.crashDelayMs ?? CRASH_DELAY_MS);
      o.log(`supervisor: the daemon stopped (exit code ${code}), start again in ${Math.round(delay / 1000)} s`);
      await sleep(delay);
    }
  })();
  return {
    done,
    async stop() {
      stopped = true;
      child?.kill();
      await done;
    },
  };
}

/** Runs the supervisor until SIGINT or SIGTERM. `daemon`: the command that starts the daemon. Output goes to ~/.zeta/logs/daemon.log. */
export async function runSupervisor(daemon: string[], logPath = DAEMON_LOG_PATH, pidPath = SUPERVISOR_PID_PATH) {
  mkdirSync(dirname(logPath), { recursive: true });
  try {
    if (statSync(logPath).size > LOG_MAX_BYTES) renameSync(logPath, `${logPath}.1`);
  } catch {
    // No log yet.
  }
  const fd = openSync(logPath, "a");
  const log = (line: string) => writeSync(fd, `${new Date().toISOString()} ${line}\n`);
  writeFileSync(pidPath, String(process.pid));
  log(`supervisor: start (pid ${process.pid})`);

  const s = supervise({
    log,
    start: () => {
      const p = Bun.spawn(daemon, {
        env: { ...process.env, [SUPERVISED_ENV]: "1" },
        stdin: "ignore",
        stdout: fd,
        stderr: fd,
        windowsHide: true,
      });
      return { exited: p.exited, kill: () => p.kill() };
    },
  });
  const stop = async () => {
    log("supervisor: stop");
    await s.stop();
    rmSync(pidPath, { force: true });
    closeSync(fd);
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  await s.done;
}
