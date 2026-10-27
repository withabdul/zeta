import { describe, expect, test } from "bun:test";
import { CRASH_DELAY_MS, RESTART_DELAY_MS, supervise, type SupervisedChild } from "../src/supervise";

/** A child whose exit the test controls. */
function child() {
  let exit!: (code: number) => void;
  const c: SupervisedChild & { exit: (code: number) => void; killed: boolean } = {
    exited: new Promise<number>((r) => (exit = r)),
    killed: false,
    exit: (code) => exit(code),
    kill: () => {
      c.killed = true;
      exit(143);
    },
  };
  return c;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("supervise", () => {
  test("starts the daemon again after an exit: short wait after code 0, long wait after a crash", async () => {
    const children: ReturnType<typeof child>[] = [];
    const waits: number[] = [];
    const lines: string[] = [];
    const s = supervise({
      start: () => (children.push(child()), children.at(-1)!),
      log: (l) => lines.push(l),
      sleep: async (ms) => void waits.push(ms),
    });
    children[0]!.exit(0);
    await tick();
    children[1]!.exit(1);
    await tick();
    expect(children).toHaveLength(3);
    expect(waits).toEqual([RESTART_DELAY_MS, CRASH_DELAY_MS]);
    expect(lines[1]).toContain("exit code 1");
    await s.stop();
    expect(children[2]!.killed).toBe(true);
    expect(children).toHaveLength(3);
  });

  test("stop during the wait starts no new daemon", async () => {
    let wake!: () => void;
    let starts = 0;
    const s = supervise({
      start: () => {
        starts++;
        const c = child();
        if (starts === 1) queueMicrotask(() => c.exit(1));
        return c;
      },
      log: () => {},
      sleep: () => new Promise<void>((r) => (wake = r)),
    });
    await tick();
    const stopped = s.stop();
    wake();
    await stopped;
    expect(starts).toBe(1);
  });
});
