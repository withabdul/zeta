import { loadConfig, loadKeys } from "@zeta/config";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

// `zeta service`: the daemon as a systemd system service, so it starts at boot and after a crash.
// The service runs as the owner's user, not root: it uses ~/.zeta and the owner's Claude sign-in.

export const SERVICE_NAME = "zeta";
export const UNIT_PATH = `/etc/systemd/system/${SERVICE_NAME}.service`;
export const SERVICE_ACTIONS = ["install", "uninstall", "status", "logs"] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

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

/** Runs a command with the terminal. Returns the exit code. Test seam. */
export type Runner = (cmd: string, args: string[]) => number;

const terminal: Runner = (cmd, args) => spawnSync(cmd, args, { stdio: "inherit" }).status ?? 1;

export interface ServiceDeps {
  run: Runner;
  say: (line: string) => void;
  platform: string;
  uid: number;
  unit: UnitOptions;
  /** Undefined = ready; else the reason the daemon cannot start. */
  notReady: () => string | undefined;
  writeTemp: (text: string) => string;
  removeTemp: (path: string) => void;
}

export function defaultServiceDeps(): ServiceDeps {
  return {
    run: terminal,
    say: (line) => console.log(line),
    platform: process.platform,
    uid: process.getuid?.() ?? -1,
    unit: { user: userInfo().username, home: homedir(), bun: process.execPath, entry: Bun.main },
    notReady: () => {
      if (!loadConfig().telegram?.owner) return "no Telegram owner in ~/.zeta/config.json";
      if (!loadKeys().telegram) return "no Telegram bot token in ~/.zeta/secrets/keys.json";
      return undefined;
    },
    writeTemp: (text) => {
      const path = join(tmpdir(), `zeta-${process.pid}.service`);
      writeFileSync(path, text);
      return path;
    },
    removeTemp: (path) => rmSync(path, { force: true }),
  };
}

/** Returns the exit code for the CLI. */
export function serviceCommand(action: ServiceAction, d: ServiceDeps = defaultServiceDeps()): number {
  if (d.platform !== "linux") {
    d.say("zeta service needs Linux with systemd. On this system, run `zeta daemon` in a terminal.");
    return 1;
  }
  if (action === "status") return d.run("systemctl", ["status", SERVICE_NAME, "--no-pager"]);
  if (action === "logs") {
    d.say("If no lines show, your user cannot read the journal: run `sudo journalctl -u zeta -f`.");
    return d.run("journalctl", ["-u", SERVICE_NAME, "-n", "100", "-f"]);
  }
  if (action === "uninstall") {
    const code = steps(d, [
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
    const code = steps(d, [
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

/** Runs the steps in order and stops at the first that fails. Returns its exit code, or 0. */
function steps(d: ServiceDeps, list: [string, string[]][]): number {
  for (const [cmd, args] of list) {
    const code = d.run(cmd, args);
    if (code !== 0) {
      d.say(`failed (exit code ${code}): ${cmd} ${args.join(" ")}`);
      return code;
    }
  }
  return 0;
}
