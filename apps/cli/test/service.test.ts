import { describe, expect, test } from "bun:test";
import {
  lastLines,
  loginCommand,
  RUN_KEY,
  systemdCommand,
  unitFile,
  UNIT_PATH,
  windowsCommand,
  type SystemdDeps,
  type WindowsDeps,
} from "../src/service";

const unit = { user: "abdul", home: "/home/abdul", bun: "/home/abdul/.bun/bin/bun", entry: "/home/abdul/zeta/apps/cli/src/index.ts" };

function deps(over: Partial<SystemdDeps> = {}, fail?: string) {
  const runs: string[] = [];
  const said: string[] = [];
  const d: SystemdDeps = {
    run: (cmd, args) => {
      const line = [cmd, ...args].join(" ");
      runs.push(line);
      return fail && line.includes(fail) ? 3 : 0;
    },
    say: (l) => said.push(l),
    uid: 1000,
    unit,
    notReady: () => undefined,
    writeTemp: () => "/tmp/zeta-1.service",
    removeTemp: (p) => runs.push(`removed ${p}`),
    ...over,
  };
  return { d, runs, said };
}

describe("unitFile", () => {
  test("runs as the owner's user with absolute paths, restarts always, starts at boot", () => {
    const text = unitFile(unit);
    expect(text).toContain("User=abdul\n");
    expect(text).toContain("Environment=HOME=/home/abdul\n");
    expect(text).toContain("Environment=PATH=/home/abdul/.bun/bin:/usr/local/sbin:");
    expect(text).toContain("ExecStart=/home/abdul/.bun/bin/bun /home/abdul/zeta/apps/cli/src/index.ts daemon\n");
    expect(text).toContain("Restart=always\n");
    expect(text).toContain("After=network-online.target\n");
    expect(text).toContain("WantedBy=multi-user.target\n");
  });

  test("a path with a space is quoted in ExecStart and Environment, not in WorkingDirectory; % is escaped", () => {
    const text = unitFile({ ...unit, home: "/home/a b", entry: "/home/abdul/my zeta/100%/index.ts" });
    expect(text).toContain('ExecStart=/home/abdul/.bun/bin/bun "/home/abdul/my zeta/100%%/index.ts" daemon');
    expect(text).toContain('Environment="HOME=/home/a b"\n');
    expect(text).toContain("WorkingDirectory=/home/a b\n");
  });
});

describe("systemdCommand", () => {
  test("install: writes the unit with sudo, enables and restarts it, removes the temp file", () => {
    const { d, runs } = deps();
    expect(systemdCommand("install", d)).toBe(0);
    expect(runs).toEqual([
      `sudo install -m 644 /tmp/zeta-1.service ${UNIT_PATH}`,
      "sudo systemctl daemon-reload",
      "sudo systemctl enable zeta",
      "sudo systemctl restart zeta",
      "removed /tmp/zeta-1.service",
    ]);
  });

  test("install stops at the first failed step and still removes the temp file", () => {
    const { d, runs, said } = deps({}, "daemon-reload");
    expect(systemdCommand("install", d)).toBe(3);
    expect(runs).toEqual([`sudo install -m 644 /tmp/zeta-1.service ${UNIT_PATH}`, "sudo systemctl daemon-reload", "removed /tmp/zeta-1.service"]);
    expect(said.at(-1)).toContain("failed (exit code 3)");
  });

  test("install refuses root and a daemon that cannot start", () => {
    for (const over of [{ uid: 0 }, { notReady: () => "no Telegram owner" }]) {
      const { d, runs } = deps(over);
      expect(systemdCommand("install", d)).toBe(1);
      expect(runs).toEqual([]);
    }
  });

  test("uninstall, status and logs", () => {
    const { d, runs } = deps();
    systemdCommand("uninstall", d);
    systemdCommand("status", d);
    systemdCommand("logs", d);
    expect(runs).toEqual([
      "sudo systemctl disable --now zeta",
      `sudo rm -f ${UNIT_PATH}`,
      "sudo systemctl daemon-reload",
      "systemctl status zeta --no-pager",
      "journalctl -u zeta -n 100 -f",
    ]);
  });
});

const winUnit = { bun: "C:\\Users\\a b\\.bun\\bin\\bun.exe", entry: "D:\\zeta\\apps\\cli\\src\\index.ts" };

function winDeps(over: Partial<WindowsDeps> = {}, state: { installed?: boolean; pid?: number } = {}) {
  const runs: string[] = [];
  const said: string[] = [];
  const d: WindowsDeps = {
    run: (cmd, args) => (runs.push([cmd, ...args].join(" ")), 0),
    check: () => (state.installed ? 0 : 1),
    say: (l) => said.push(l),
    unit: winUnit,
    notReady: () => undefined,
    supervisorPid: () => state.pid,
    startNow: () => runs.push("start now"),
    follow: async (p) => (runs.push(`follow ${p}`), 0),
    logPath: "C:\\Users\\a b\\.zeta\\logs\\daemon.log",
    ...over,
  };
  return { d, runs, said };
}

describe("windowsCommand", () => {
  test("loginCommand starts the supervisor with no window; paths with a space are quoted", () => {
    expect(loginCommand(winUnit)).toBe(
      'conhost.exe --headless "C:\\Users\\a b\\.bun\\bin\\bun.exe" "D:\\zeta\\apps\\cli\\src\\index.ts" daemon --supervise',
    );
  });

  test("install: writes the Run key, stops the old supervisor, starts the new one", async () => {
    const { d, runs } = winDeps({}, { pid: 42 });
    expect(await windowsCommand("install", d)).toBe(0);
    expect(runs).toEqual([`reg add ${RUN_KEY} /v Zeta /t REG_SZ /d ${loginCommand(winUnit)} /f`, "taskkill /PID 42 /T /F", "start now"]);
  });

  test("install refuses a daemon that cannot start", async () => {
    const { d, runs } = winDeps({ notReady: () => "no Telegram owner" });
    expect(await windowsCommand("install", d)).toBe(1);
    expect(runs).toEqual([]);
  });

  test("uninstall removes the Run key and stops the supervisor; with nothing installed it only says so", async () => {
    const a = winDeps({}, { installed: true, pid: 42 });
    expect(await windowsCommand("uninstall", a.d)).toBe(0);
    expect(a.runs).toEqual([`reg delete ${RUN_KEY} /v Zeta /f`, "taskkill /PID 42 /T /F"]);
    const b = winDeps();
    expect(await windowsCommand("uninstall", b.d)).toBe(0);
    expect(b.runs).toEqual([]);
  });

  test("status: 0 only when installed and running; logs follow the log file", async () => {
    const on = winDeps({}, { installed: true, pid: 42 });
    expect(await windowsCommand("status", on.d)).toBe(0);
    expect(on.said).toEqual(expect.arrayContaining(["Supervisor: runs (pid 42)"]));
    const off = winDeps({}, { installed: true });
    expect(await windowsCommand("status", off.d)).toBe(3);
    expect(off.said).toContain("Supervisor: does not run");
    await windowsCommand("logs", off.d);
    expect(off.runs).toEqual([`follow ${off.d.logPath}`]);
  });

  test("lastLines keeps the last n lines", () => {
    expect(lastLines("a\nb\nc\n", 2)).toBe("b\nc\n");
    expect(lastLines("a\nb", 5)).toBe("a\nb\n");
    expect(lastLines("", 5)).toBe("");
  });
});
