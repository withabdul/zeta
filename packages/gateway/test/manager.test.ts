import { describe, expect, test } from "bun:test";
import { MEDIA_HINT, Session, type Media, type TurnResult, type UserInput } from "@zeta/core";
import {
  Approvals,
  HELP,
  Questions,
  replyText,
  SessionManager,
  SessionStore,
  type ChannelAdapter,
  type Command,
  type InboundEvent,
  type ManagerOptions,
  type OutboundMessage,
} from "../src";

class FakeAdapter implements ChannelAdapter {
  readonly channel = "test";
  readonly capabilities = { markdown: false, maxLength: 100, buttons: true, files: false };
  readonly sent: { to: string; msg: OutboundMessage }[] = [];
  async start() {}
  async stop() {}
  async send(to: string, msg: OutboundMessage) {
    this.sent.push({ to, msg });
  }
  readonly typings: string[] = [];
  async typing(to: string) {
    this.typings.push(to);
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

function setup(
  run?: (s: Session, text: string, signal: AbortSignal) => Promise<TurnResult>,
  commands?: Command[],
  more: Pick<ManagerOptions, "prepare" | "questions" | "compact" | "idleDue" | "status" | "keepsMedia"> = {},
) {
  const adapter = new FakeAdapter();
  const store = new SessionStore(":memory:");
  const approvals = new Approvals((m) => adapter.send("owner", m));
  const turns: string[] = [];
  const inputs: UserInput[] = [];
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
    runTurn: async (s, input, signal) => {
      turns.push(input.text);
      inputs.push(input);
      return run ? run(s, input.text, signal) : done(`echo ${input.text}`);
    },
    afterTurn: (_s, text) => after.push(text),
    commands,
    ...more,
  });
  const idle = async () => {
    for (let i = 0; i < 20; i++) await Bun.sleep(0);
  };
  return { adapter, store, approvals, manager, turns, inputs, after, idle };
}

describe("SessionManager", () => {
  test("a message runs a turn and the reply goes back to the chat", async () => {
    const { adapter, manager, after, store, idle } = setup();
    manager.handle(event({ text: "hello" }));
    await idle();
    expect(adapter.sent).toEqual([{ to: "c1", msg: { text: "echo hello", markdown: true } }]);
    expect(after).toEqual(["hello"]);
    expect(store.load("test:c1")).toBeDefined();
  });

  test("the session's origin is its session key, and the reply goes to its topic", async () => {
    const origins: (string | undefined)[] = [];
    const first = setup(async (s) => (origins.push(s.origin), done("ok")));
    first.manager.handle(event({ conversationId: "-100:t3:u1" }));
    await first.idle();
    expect(origins).toEqual(["test:-100:t3:u1"]);
    expect(first.adapter.sent[0]!.to).toBe("-100:t3:u1");
  });

  test("typing shows while a turn runs and stops after it; command replies are plain text", async () => {
    const g = gate();
    const { adapter, manager, idle } = setup(async () => (await g.opened, done("ok")));
    manager.handle(event({ conversationId: "c9" }));
    await idle();
    expect(adapter.typings).toEqual(["c9"]);
    g.release();
    await idle();
    manager.handle(event({ kind: "command", text: "/status", conversationId: "c9" }));
    await idle();
    expect(adapter.typings).toEqual(["c9"]);
    expect(adapter.sent.map((s) => s.msg.markdown)).toEqual([true, undefined]);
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
      runTurn: async (s, input) => ((seen = s), done(input.text)),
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

  test("more commands: the owner can run them and sees them in the help; other senders cannot", async () => {
    const args: string[] = [];
    const jobs: Command = { name: "/jobs", help: "list jobs", run: (_e, a) => (args.push(a), "the jobs") };
    const { adapter, manager, turns, idle } = setup(undefined, [jobs]);
    manager.handle(event({ kind: "command", text: "/jobs@zeta_bot  rm abc " }));
    manager.handle(event({ kind: "command", text: "/start" }));
    manager.handle(event({ kind: "command", text: "/jobs", sender: { id: "2", trust: "allowed-sender" }, conversationId: "c2" }));
    await idle();
    expect(args).toEqual(["rm abc"]);
    const to = (c: string) => adapter.sent.filter((s) => s.to === c).map((s) => s.msg.text);
    expect(to("c1")).toContain("the jobs");
    expect(to("c1")).toContain(`${HELP}\n/jobs: list jobs`);
    expect(to("c2")).toEqual([HELP]);
    expect(turns).toEqual([]);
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

  const photo: Media = { kind: "image", path: "/m/1.jpg", mime: "image/jpeg" };

  test("a message with media and no text runs a turn with the media; the reply has the /new hint", async () => {
    const { adapter, manager, inputs, idle } = setup();
    manager.handle(event({ text: "", attachments: [photo] }));
    await idle();
    expect(inputs).toEqual([{ text: "", media: [photo] }]);
    expect(adapter.texts()[0]).toBe(`echo \n\n_${MEDIA_HINT}_`);
  });

  test("no /new hint when prepare removed all media", async () => {
    const { adapter, manager, idle } = setup(undefined, undefined, { prepare: async (_e, _s, input) => ({ text: input.text }) });
    manager.handle(event({ text: "x", attachments: [photo] }));
    await idle();
    expect(adapter.texts()).toEqual(["echo x"]);
  });

  test("prepare runs before the turn; the memory writer gets the owner's own text", async () => {
    const seen: InboundEvent[] = [];
    const { manager, inputs, after, idle } = setup(undefined, undefined, {
      prepare: async (e, _s, input) => (seen.push(e), { text: `${input.text}\n\n[note]` }),
    });
    manager.handle(event({ text: "look", attachments: [photo] }));
    await idle();
    expect(seen[0]!.attachments).toEqual([photo]);
    expect(inputs).toEqual([{ text: "look\n\n[note]" }]);
    expect(after).toEqual(["look"]);
  });

  test("no typing while a question waits; /stop then stops the turn", async () => {
    const asked = gate();
    let answer!: (ok: boolean) => void;
    const { adapter, manager, turns, idle } = setup(undefined, undefined, {
      prepare: async (_e, _s, input) => {
        asked.release();
        await new Promise<boolean>((r) => (answer = r));
        return input;
      },
    });
    manager.handle(event({ attachments: [photo] }));
    await asked.opened;
    expect(adapter.typings).toEqual([]);
    manager.handle(event({ kind: "command", text: "/stop" }));
    answer(true);
    await idle();
    expect(turns).toEqual([]);
    expect(adapter.texts()).toContain("Stopped.");
  });

  test("an answer goes to the question; only the asked sender answers", async () => {
    const adapter = new FakeAdapter();
    const questions = new Questions((to, m) => adapter.send(to, m));
    const { manager } = setup(undefined, undefined, { questions });
    const reply = questions.request({ conversationId: "c1", senderId: "1", text: "Frames?" });
    await Bun.sleep(0);
    const id = adapter.sent[0]!.msg.buttons![0]!.data.split(":")[2]!;
    manager.handle(event({ kind: "answer", sender: { id: "2", trust: "allowed-sender" }, answer: { id, ok: true } }));
    expect(questions.size).toBe(1);
    manager.handle(event({ kind: "answer", answer: { id, ok: true } }));
    expect(await reply).toBe(true);
  });

  test("no /new hint when the engine does not keep media", async () => {
    const { adapter, manager, idle } = setup(undefined, undefined, { keepsMedia: () => false });
    manager.handle(event({ text: "", attachments: [{ kind: "image", path: "/m/a.png", mime: "image/png" }] }));
    await idle();
    expect(adapter.texts()).toEqual(["echo "]);
  });

  test("/compact compacts the session and saves it; not while a turn runs; /status has the extra lines", async () => {
    const g = gate();
    const compacted: string[] = [];
    const { adapter, manager, store, idle } = setup(
      async () => {
        await g.opened;
        return done("ok");
      },
      undefined,
      {
        compact: async (s, why) => {
          compacted.push(why);
          s.compactedAt = 42;
          return "Compacted 4 messages.";
        },
        status: () => ["Context: 1K / 1M tokens (0%)"],
      },
    );
    manager.handle(event({ kind: "command", text: "/compact" }));
    await idle();
    expect(adapter.texts()).toEqual(["No session in memory: nothing to compact."]);
    manager.handle(event({ text: "work" }));
    await idle();
    manager.handle(event({ kind: "command", text: "/compact" }));
    await idle();
    expect(adapter.texts().at(-1)).toBe("A turn runs. Send /compact after it ends.");
    g.release();
    await idle();
    manager.handle(event({ kind: "command", text: "/compact" }));
    await idle();
    expect(compacted).toEqual(["owner"]);
    expect(adapter.texts().at(-1)).toBe("Compacted 4 messages.");
    expect(store.load("test:c1")).toBeDefined();
    manager.handle(event({ kind: "command", text: "/status" }));
    await idle();
    expect(adapter.texts().at(-1)).toEndWith("Context: 1K / 1M tokens (0%)");
    manager.handle(event({ kind: "command", text: "/help" }));
    await idle();
    expect(adapter.texts().at(-1)).toContain("/compact:");
  });

  test("a failed /compact says so; the help has no /compact without the option", async () => {
    const { adapter, manager, idle } = setup(undefined, undefined, {
      compact: async () => {
        throw new Error("quota");
      },
    });
    manager.handle(event({ text: "hi" }));
    await idle();
    manager.handle(event({ kind: "command", text: "/compact" }));
    await idle();
    expect(adapter.texts().at(-1)).toBe("Compaction failed: quota. The history stays.");
    const plain = setup();
    plain.manager.handle(event({ kind: "command", text: "/help" }));
    await plain.idle();
    expect(plain.adapter.texts()[0]).not.toContain("/compact");
  });

  test("idle checks compact due sessions without a reply; a message meanwhile waits and runs after", async () => {
    const g = gate();
    const compacted: string[] = [];
    let due = false;
    const { adapter, manager, turns, idle } = setup(undefined, undefined, {
      compact: async (_s, why) => {
        compacted.push(why);
        await g.opened;
        return "done";
      },
      idleDue: () => due,
    });
    manager.handle(event({ text: "first" }));
    await idle();
    await manager.checkIdle();
    expect(compacted).toEqual([]);
    due = true;
    const check = manager.checkIdle();
    await idle();
    manager.handle(event({ text: "second" }));
    await idle();
    expect(turns).toEqual(["first"]);
    due = false;
    g.release();
    await check;
    await idle();
    expect(compacted).toEqual(["idle"]);
    expect(turns).toEqual(["first", "second"]);
    expect(adapter.texts()).toEqual(["echo first", "echo second"]);
  });
});

describe("replyText", () => {
  test("done, stopped, budget", () => {
    expect(replyText(done("ok"))).toBe("ok");
    expect(replyText({ status: "stopped", text: "", steps: 0, costUsd: 0 })).toBe("Stopped.");
    expect(replyText({ status: "budget", text: "part", steps: 9, costUsd: 1, reason: "max steps" })).toBe("part\n\nTurn ended (budget: max steps).");
  });
});
