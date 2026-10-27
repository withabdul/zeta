import { describe, expect, test } from "bun:test";
import { serviceCommand, unitFile, UNIT_PATH, type ServiceDeps } from "../src/service";

const unit = { user: "abdul", home: "/home/abdul", bun: "/home/abdul/.bun/bin/bun", entry: "/home/abdul/zeta/apps/cli/src/index.ts" };

function deps(over: Partial<ServiceDeps> = {}, fail?: string) {
  const runs: string[] = [];
  const said: string[] = [];
  const d: ServiceDeps = {
    run: (cmd, args) => {
      const line = [cmd, ...args].join(" ");
      runs.push(line);
      return fail && line.includes(fail) ? 3 : 0;
    },
    say: (l) => said.push(l),
    platform: "linux",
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

describe("serviceCommand", () => {
  test("install: writes the unit with sudo, enables and restarts it, removes the temp file", () => {
    const { d, runs } = deps();
    expect(serviceCommand("install", d)).toBe(0);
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
    expect(serviceCommand("install", d)).toBe(3);
    expect(runs).toEqual([`sudo install -m 644 /tmp/zeta-1.service ${UNIT_PATH}`, "sudo systemctl daemon-reload", "removed /tmp/zeta-1.service"]);
    expect(said.at(-1)).toContain("failed (exit code 3)");
  });

  test("install refuses root, a daemon that cannot start, and a system without systemd", () => {
    for (const over of [{ uid: 0 }, { notReady: () => "no Telegram owner" }, { platform: "win32" }]) {
      const { d, runs } = deps(over);
      expect(serviceCommand("install", d)).toBe(1);
      expect(runs).toEqual([]);
    }
  });

  test("uninstall, status and logs", () => {
    const { d, runs } = deps();
    serviceCommand("uninstall", d);
    serviceCommand("status", d);
    serviceCommand("logs", d);
    expect(runs).toEqual([
      "sudo systemctl disable --now zeta",
      `sudo rm -f ${UNIT_PATH}`,
      "sudo systemctl daemon-reload",
      "systemctl status zeta --no-pager",
      "journalctl -u zeta -n 100 -f",
    ]);
  });
});
