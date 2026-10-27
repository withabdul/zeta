import { DAEMON_LOG_PATH, loadConfig, loadKeys, SUPERVISOR_PID_PATH } from "@zeta/config";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, watchFile, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

// `zeta service`: the daemon starts by itself and starts again after a crash.
// Linux: a systemd system service; it starts at boot. Windows: `zeta daemon --supervise` at login, with no window.
// The daemon runs as the owner's user, not root: it uses ~/.zeta and the owner's Claude sign-in.

export const SERVICE_NAME = "zeta";
export const UNIT_PATH = `/etc/systemd/system/${SERVICE_NAME}.service`;
export const SERVICE_ACTIONS = ["install", "uninstall", "status", "logs"] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

/** Returns the exit code for the CLI. */
export function serviceCommand(action: ServiceAction, platform: string = process.platform): number | Promise<number> {
  if (platform === "linux") return systemdCommand(action, defaultSystemdDeps());
  if (platform === "win32") return windowsCommand(action, defaultWindowsDeps());
  console.log("zeta service needs Linux with systemd or Windows. On this system, run `zeta daemon --supervise` in a terminal.");
  return 1;
}

/** Runs a command with the terminal. Returns the exit code. Test seam. */
export type Runner = (cmd: string, args: string[]) => number;

const terminal: Runner = (cmd, args) => spawnSync(cmd, args, { stdio: "inherit" }).status ?? 1;
const quiet: Runner = (cmd, args) => spawnSync(cmd, args, { stdio: "ignore" }).status ?? 1;

function notReady(): string | undefined {
  if (!loadConfig().telegram?.owner) return "no Telegram owner in ~/.zeta/config.json";
  if (!loadKeys().telegram) return "no Telegram bot token in ~/.zeta/secrets/keys.json";
  return undefined;
}

/** Runs the steps in order and stops at the first that fails. Returns its exit code, or 0. */
function steps(run: Runner, say: (line: string) => void, list: [string, string[]][]): number {
  for (const [cmd, args] of list) {
    const code = run(cmd, args);
    if (code !== 0) {
      say(`failed (exit code ${code}): ${cmd} ${args.join(" ")}`);
      return code;
    }
  }
  return 0;
}

// ---- Linux: systemd ----

export interface UnitOptions {
  user: string;
  home: string;
  /** Absolute path of the bun binary. */
  bun: string;
  /** Absolute path of the CLI entry script. */
  entry: string;
}

/** A word for ExecStart and Environment (they take quotes): quoted when it has a space; "%" is a systemd specifier. */
const word = (s: string) => {
  const t = s.replaceAll("%", "%%");
  return /[\s"\\]/.test(t) ? `"${t.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : t;
};

export function unitFile(o: UnitOptions): string {
  // The Agent SDK starts processes, so bun must be on PATH too.
  const path = [dirname(o.bun), "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"].join(":");
  return [
    "[Unit]",
    "Description=Zeta daemon (Telegram, scheduler)",
    "Wants=network-online.target",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `User=${o.user}`,
    // A path setting: no quotes, a space is part of the path.
    `WorkingDirectory=${o.home.replaceAll("%", "%%")}`,
    `Environment=${word(`HOME=${o.home}`)}`,
    `Environment=${word(`PATH=${path}`)}`,
    `ExecStart=${[o.bun, o.entry, "daemon"].map(word).join(" ")}`,
    // always: /restart exits with code 0, and systemd starts the daemon again.
    "Restart=always",
    "RestartSec=10",
    "TimeoutStopSec=30",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

export interface SystemdDeps {
  run: Runner;
  say: (line: string) => void;
  uid: number;
  unit: UnitOptions;
  /** Undefined = ready; else the reason the daemon cannot start. */
  notReady: () => string | undefined;
  writeTemp: (text: string) => string;
  removeTemp: (path: string) => void;
}

export function defaultSystemdDeps(): SystemdDeps {
  return {
    run: terminal,
    say: (line) => console.log(line),
    uid: process.getuid?.() ?? -1,
    unit: { user: userInfo().username, home: homedir(), bun: process.execPath, entry: Bun.main },
    notReady,
    writeTemp: (text) => {
      const path = join(tmpdir(), `zeta-${process.pid}.service`);
      writeFileSync(path, text);
      return path;
    },
    removeTemp: (path) => rmSync(path, { force: true }),
  };
}

export function systemdCommand(action: ServiceAction, d: SystemdDeps): number {
  if (action === "status") return d.run("systemctl", ["status", SERVICE_NAME, "--no-pager"]);
  if (action === "logs") {
    d.say("If no lines show, your user cannot read the journal: run `sudo journalctl -u zeta -f`.");
    return d.run("journalctl", ["-u", SERVICE_NAME, "-n", "100", "-f"]);
  }
  if (action === "uninstall") {
    const code = steps(d.run, d.say, [
      ["sudo", ["systemctl", "disable", "--now", SERVICE_NAME]],
      ["sudo", ["rm", "-f", UNIT_PATH]],
      ["sudo", ["systemctl", "daemon-reload"]],
    ]);
    if (!code) d.say("The Zeta service is removed. ~/.zeta stays.");
    return code;
  }

  // install
  if (d.uid === 0) {
    d.say("Run `zeta service install` as your own user, not as root: the service runs as the user that installs it. Zeta asks sudo for the system steps.");
    return 1;
  }
  const reason = d.notReady();
  if (reason) {
    d.say(`The daemon cannot start: ${reason}. Run \`zeta setup gateway\` first.`);
    return 1;
  }
  d.say(`Zeta installs ${UNIT_PATH} (user ${d.unit.user}). sudo can ask for your password.`);
  const temp = d.writeTemp(unitFile(d.unit));
  try {
    const code = steps(d.run, d.say, [
      ["sudo", ["install", "-m", "644", temp, UNIT_PATH]],
      ["sudo", ["systemctl", "daemon-reload"]],
      ["sudo", ["systemctl", "enable", SERVICE_NAME]],
      // restart: an installed service gets the new unit and the new code.
      ["sudo", ["systemctl", "restart", SERVICE_NAME]],
    ]);
    if (code) return code;
  } finally {
    d.removeTemp(temp);
  }
  d.say("Zeta runs as a service now: it starts at boot and after a crash.");
  d.say("Stop a `zeta daemon` that runs in a terminal: two daemons with one bot token get a conflict.");
  d.say("Status: `zeta service status`. Logs: `zeta service logs`. Restart from Telegram: /restart.");
  return 0;
}

// ---- Windows: start at login ----

/** The per-user Run key: no admin rights, and Windows starts it after the user logs in. */
export const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const RUN_VALUE = "Zeta";

/** The command in the Run key. conhost --headless gives bun a console with no window. Windows paths cannot have a `"`. */
export function loginCommand(o: { bun: string; entry: string }): string {
  return `conhost.exe --headless "${o.bun}" "${o.entry}" daemon --supervise`;
}

export interface WindowsDeps {
  run: Runner;
  /** Like run, with no output. */
  check: Runner;
  say: (line: string) => void;
  unit: { bun: string; entry: string };
  notReady: () => string | undefined;
  /** Process ID of the supervisor that runs now, or undefined. */
  supervisorPid: () => number | undefined;
  /** Starts the supervisor now, with no window. */
  startNow: () => void;
  /** Shows the end of the log and then new lines, until Ctrl+C. */
  follow: (path: string) => Promise<number>;
  logPath: string;
}

export function defaultWindowsDeps(): WindowsDeps {
  const unit = { bun: process.execPath, entry: Bun.main };
  return {
    run: terminal,
    check: quiet,
    say: (line) => console.log(line),
    unit,
    notReady,
    supervisorPid: () => {
      try {
        const pid = Number(readFileSync(SUPERVISOR_PID_PATH, "utf8").trim());
        if (!Number.isInteger(pid) || pid <= 0) return undefined;
        process.kill(pid, 0); // Throws when no process has this ID.
        return pid;
      } catch {
        return undefined;
      }
    },
    startNow: () => spawn(unit.bun, [unit.entry, "daemon", "--supervise"], { detached: true, stdio: "ignore", windowsHide: true }).unref(),
    follow,
    logPath: DAEMON_LOG_PATH,
  };
}

export function windowsCommand(action: ServiceAction, d: WindowsDeps): number | Promise<number> {
  if (action === "logs") return d.follow(d.logPath);
  const installed = d.check("reg", ["query", RUN_KEY, "/v", RUN_VALUE]) === 0;
  const pid = d.supervisorPid();
  // /T: also the daemon, a child of the supervisor.
  const stop = (p: number) => d.run("taskkill", ["/PID", String(p), "/T", "/F"]);

  if (action === "status") {
    d.say(`Start at login: ${installed ? "on" : "off"} (${RUN_KEY}, value ${RUN_VALUE})`);
    d.say(pid ? `Supervisor: runs (pid ${pid})` : "Supervisor: does not run");
    d.say(`Log: ${d.logPath}`);
    return installed && pid ? 0 : 3;
  }
  if (action === "uninstall") {
    if (installed) {
      const code = d.run("reg", ["delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
      if (code) return code;
    }
    if (pid) stop(pid);
    d.say("Zeta does not start at login now, and the daemon is stopped. ~/.zeta stays.");
    return 0;
  }

  // install
  const reason = d.notReady();
  if (reason) {
    d.say(`The daemon cannot start: ${reason}. Run \`zeta setup gateway\` first.`);
    return 1;
  }
  const code = d.run("reg", ["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", loginCommand(d.unit), "/f"]);
  if (code) return code;
  // A supervisor that runs uses the old code: stop it, then start the new one.
  if (pid) stop(pid);
  d.startNow();
  d.say("Zeta runs now with no window, and starts again after each login and after a crash.");
  d.say("Stop a `zeta daemon` that runs in a terminal: two daemons with one bot token get a conflict.");
  d.say("Status: `zeta service status`. Logs: `zeta service logs`. Restart from Telegram: /restart.");
  return 0;
}

/** Shows the last lines of the log, then the new lines, until Ctrl+C. */
async function follow(path: string): Promise<number> {
  if (!existsSync(path)) {
    console.log(`No log yet: ${path}. Start the service with \`zeta service install\`.`);
    return 1;
  }
  const text = readFileSync(path, "utf8");
  process.stdout.write(lastLines(text, 100));
  let offset = Buffer.byteLength(text);
  watchFile(path, { interval: 1000 }, () => {
    const size = statSync(path).size;
    if (size < offset) offset = 0; // The supervisor moved the log to daemon.log.1.
    if (size === offset) return;
    const all = readFileSync(path);
    process.stdout.write(all.subarray(offset, size).toString("utf8"));
    offset = size;
  });
  return new Promise(() => {});
}

export function lastLines(text: string, n: number): string {
  const lines = text.split("\n");
  const end = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  const tail = lines.slice(Math.max(0, end - n), end).join("\n");
  return tail ? `${tail}\n` : "";
}
