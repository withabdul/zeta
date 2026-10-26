import { describe, expect, test } from "bun:test";
import { Session, type TurnResult } from "@zeta/core";
import { Approvals, replyText, SessionManager, SessionStore, type ChannelAdapter, type InboundEvent, type OutboundMessage } from "../src";

class FakeAdapter implements ChannelAdapter {
  readonly channel = "test";
  readonly capabilities = { markdown: false, maxLength: 100, buttons: true, files: false };
  readonly sent: { to: string; msg: OutboundMessage }[] = [];
  async start() {}
  async stop() {}
  async send(to: string, msg: OutboundMessage) {
    this.sent.push({ to, msg });
  }
  texts = () => this.sent.map((s) => s.msg.text);
}

const event = (over: Partial<InboundEvent> = {}): InboundEvent => ({
  id: crypto.randomUUID(),
  kind: "message",
  channel: "test",
  sender: { id: "1", trust: "owner" },
  conversationId: "c1",
  text: "hi",
  at: new Date().toISOString(),
  ...over,
});

const done = (text: string): TurnResult => ({ status: "done", text, steps: 1, costUsd: 0.01 });

/** A turn that waits until release() or an abort. */
function gate() {
  let release!: () => void;
  const opened = new Promise<void>((r) => (release = r));
  return { opened, release };
}

function setup(run?: (s: Session, text: string, signal: AbortSignal) => Promise<TurnResult>) {
  const adapter = new FakeAdapter();
  const store = new SessionStore(":memory:");
  const approvals = new Approvals((m) => adapter.send("owner", m));
  const turns: string[] = [];
  const after: string[] = [];
  const manager = new SessionManager({
    adapters: [adapter],
    store,
    approvals,
    newSession: (e) => {
      const s = new Session(crypto.randomUUID(), "assistant", "/work");
      s.trust = e.sender.trust;
      return s;
    },
    runTurn: async (s, text, signal) => {
      turns.push(text);
      return run ? run(s, text, signal) : done(`echo ${text}`);
    },
    afterTurn: (_s, text) => after.push(text),
  });
  const idle = async () => {
    for (let i = 0; i < 20; i++) await Bun.sleep(0);
  };
  return { adapter, store, approvals, manager, turns, after, idle };
}

describe("SessionManager", () => {
  test("a message runs a turn and the reply goes back to the chat", async () => {
    const { adapter, manager, after, store, idle } = setup();
    manager.handle(event({ text: "hello" }));
    await idle();
    expect(adapter.sent).toEqual([{ to: "c1", msg: { text: "echo hello" } }]);
    expect(after).toEqual(["hello"]);
    expect(store.load("test:c1")).toBeDefined();
  });

  test("one turn at a time per session: the next message waits", async () => {
    const g = gate();
    const { adapter, manager, turns, idle } = setup(async (_s, text) => {
      if (text === "first") await g.opened;
      return done(text);
    });
    manager.handle(event({ text: "first" }));
    manager.handle(event({ text: "second" }));
    await idle();
    expect(turns).toEqual(["first"]);
    g.release();
    await idle();
    expect(turns).toEqual(["first", "second"]);
    expect(adapter.texts()).toEqual(["first", "second"]);
  });

  test("other chats do not wait", async () => {
    const g = gate();
    const { manager, turns, idle } = setup(async (_s, text) => {
      if (text === "slow") await g.opened;
      return done(text);
    });
    manager.handle(event({ text: "slow" }));
    manager.handle(event({ text: "fast", conversationId: "c2" }));
    await idle();
    expect(turns).toEqual(["slow", "fast"]);
    g.release();
  });

  test("/stop aborts the turn and clears the queue", async () => {
    const { adapter, manager, turns, after, idle } = setup(
      (_s, _t, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ status: "stopped", text: "", steps: 0, costUsd: 0 }))),
    );
    manager.handle(event({ text: "long" }));
    manager.handle(event({ text: "queued" }));
    await idle();
    manager.handle(event({ kind: "command", text: "/stop" }));
    await idle();
    expect(turns).toEqual(["long"]);
    expect(adapter.texts()).toEqual(["Stopping the turn.", "Stopped."]);
    expect(after).toEqual([]);
  });

  test("/stop with no turn says so", async () => {
    const { adapter, manager, idle } = setup();
    manager.handle(event({ kind: "command", text: "/stop" }));
    await idle();
    expect(adapter.texts()).toEqual(["No turn runs."]);
  });

  test("/new removes the session; the next message gets a new one", async () => {
    const ids: string[] = [];
    const { manager, store, idle } = setup(async (s, text) => (ids.push(s.id), done(text)));
    manager.handle(event({ text: "a" }));
    await idle();
    manager.handle(event({ kind: "command", text: "/new" }));
    await idle();
    expect(store.load("test:c1")).toBeUndefined();
    manager.handle(event({ text: "b" }));
    await idle();
    expect(ids[0]).not.toBe(ids[1]);
  });

  test("a session loads from the store after a restart", async () => {
    const { store, idle } = setup();
    const old = new Session("saved", "assistant", "/work");
    old.engine = { sessionId: "sdk-9", costUsd: 2 };
    store.save("test:c1", old);
    let seen: Session | undefined;
    const m2 = new SessionManager({
      adapters: [new FakeAdapter()],
      store,
      approvals: new Approvals(async () => {}),
      newSession: () => new Session("fresh", "assistant", "/work"),
      runTurn: async (s, text) => ((seen = s), done(text)),
    });
    m2.handle(event());
    await idle();
    expect(seen!.id).toBe("saved");
    expect(seen!.engine.sessionId).toBe("sdk-9");
  });

  test("/status shows the session; other commands show help", async () => {
    const { adapter, manager, idle } = setup();
    manager.handle(event({ kind: "command", text: "/status" }));
    manager.handle(event({ text: "hi" }));
    await idle();
    manager.handle(event({ kind: "command", text: "/status@zeta_bot" }));
    manager.handle(event({ kind: "command", text: "/start" }));
    await idle();
    const texts = adapter.texts();
    expect(texts[0]).toBe("No session yet.");
    expect(texts[2]).toContain("Mode: assistant");
    expect(texts[3]).toContain("/stop");
  });

  test("only the owner can answer an approval", async () => {
    const { approvals, adapter, manager } = setup();
    const answer = approvals.request({ sessionId: "s", tool: "Bash", args: {}, reason: "deploy", guarded: false });
    await Bun.sleep(0);
    const id = adapter.sent[0]!.msg.buttons![0]!.data.split(":")[1]!;
    manager.handle(event({ kind: "approval", sender: { id: "2", trust: "allowed-sender" }, approval: { id, ok: true } }));
    expect(approvals.size).toBe(1);
    manager.handle(event({ kind: "approval", approval: { id, ok: true } }));
    expect(await answer).toBe(true);
  });

  test("a turn that throws becomes an error reply", async () => {
    const { adapter, manager, idle } = setup(async () => {
      throw new Error("boom");
    });
    manager.handle(event());
    await idle();
    expect(adapter.texts()[0]).toBe("Turn ended (error: boom).");
  });
});

describe("replyText", () => {
  test("done, stopped, budget", () => {
    expect(replyText(done("ok"))).toBe("ok");
    expect(replyText({ status: "stopped", text: "", steps: 0, costUsd: 0 })).toBe("Stopped.");
    expect(replyText({ status: "budget", text: "part", steps: 9, costUsd: 1, reason: "max steps" })).toBe("part\n\nTurn ended (budget: max steps).");
  });
});
