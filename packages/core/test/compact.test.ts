import { describe, expect, test } from "bun:test";
import {
  compactHistory,
  compactReply,
  contextLine,
  cutIndex,
  dropOldMedia,
  FakeCompleter,
  FakeProvider,
  formatTokens,
  isSummary,
  OutputStore,
  PolicyEngine,
  Session,
  STEER_NOTE,
  stubOld,
  ToolRegistry,
  ZetaEngine,
  type Message,
  type Summary,
} from "../src";

const user = (content: string): Message => ({ role: "user", content });
const reply = (content: string): Message => ({ role: "assistant", content, toolCalls: [] });
const callMsg = (id: string, reasoning?: string): Message => ({
  role: "assistant",
  content: "",
  toolCalls: [{ id, name: "read", args: { path: `/f/${id}` } }],
  ...(reasoning ? { reasoning } : {}),
});
const tool = (id: string, content: string): Message => ({ role: "tool", toolCallId: id, name: "read", content, isError: false });
const long = (n = 500) => Array.from({ length: n / 10 }, (_, i) => `line ${i} xx`).join("\n");

/** A history of n turns: user, a tool call with a long result, a reply. */
function turns(n: number): Message[] {
  const out: Message[] = [];
  for (let i = 1; i <= n; i++) out.push(user(`q${i}`), callMsg(`c${i}`, `think ${i}`), tool(`c${i}`, long()), reply(`a${i}`));
  return out;
}

const summary: Summary = {
  goal: "fix the build",
  done: ["read /f/c1"],
  open: ["run the tests"],
  decisions: [],
  files_touched: ["/f/c1"],
  user_corrections: ["use bun, not npm"],
  handles: [],
};

describe("cut point", () => {
  test("keeps the last turns; a cut is always at a user message", () => {
    const h = turns(4);
    expect(cutIndex(h, 2)).toBe(8);
    expect(h[8]).toEqual(user("q3"));
    expect(cutIndex(h, 4)).toBe(0);
  });

  test("steer messages and the summary do not start a turn", () => {
    const h = [user("<summary>\nx\n</summary>"), ...turns(2)];
    h.splice(4, 0, user(`${STEER_NOTE}\n\nstop`));
    expect(cutIndex(h, 1)).toBe(6);
    expect(h[6]).toEqual(user("q2"));
  });
});

describe("stubs and media", () => {
  test("old long outputs become stubs with a handle; old reasoning goes; the last turns stay", () => {
    const h = turns(4);
    const store = new OutputStore();
    expect(stubOld(h, (t) => store.save(t), 3)).toBe(2);
    expect(h[2]).toMatchObject({ role: "tool", content: '[old output of read removed (50 lines). read_output("out_1", 1, 200) shows it.]' });
    expect(h[1]).not.toHaveProperty("reasoning");
    expect(store.read("out_1", 1, 1)).toBe("line 0 xx");
    // Turns 2 to 4 stay.
    expect(h[6]).toEqual(tool("c2", long()));
    expect(h[5]).toHaveProperty("reasoning");
    // A second run changes nothing.
    expect(stubOld(h, (t) => store.save(t), 3)).toBe(0);
  });

  test("old reasoning details go with the reasoning", () => {
    const h = turns(2);
    h[1] = { ...(h[1] as Extract<Message, { role: "assistant" }>), reasoning: undefined, reasoningDetails: [{ type: "reasoning.text", text: "x" }] };
    stubOld(h, (t) => t, 1);
    expect(h[1]).not.toHaveProperty("reasoningDetails");
    expect(h[1]).not.toHaveProperty("reasoning");
  });

  test("an output with a handle keeps it; a short output stays", () => {
    const h = [user("q1"), callMsg("a"), tool("a", `(80 lines, full output: out_9)\n${long()}`), callMsg("b"), tool("b", "short"), reply("r"), ...turns(1)];
    stubOld(h, () => "out_new", 1);
    expect((h[2] as { content: string }).content).toContain('read_output("out_9"');
    expect(h[4]).toEqual(tool("b", "short"));
  });

  test("old media become text lines", () => {
    const h: Message[] = [
      { role: "user", content: "look", media: [{ kind: "image", path: "/m/2026-10-01/a.png", mime: "image/png" }] },
      reply("a cat"),
      ...turns(3),
    ];
    expect(dropOldMedia(h, 3)).toBe(1);
    expect(h[0]).toEqual(user("look\n\n[image a.png was removed from the context]"));
  });
});

describe("compactHistory", () => {
  test("old messages become one summary message; the last turns stay", async () => {
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(4));
    s.context = { inputTokens: 50_000, cachedTokens: 40_000 };
    const completer = new FakeCompleter([summary]);
    const r = await compactHistory(s, { completer, model: "smol" }, 2, 1234);
    expect(r).toMatchObject({ removed: 8, beforeTokens: 50_000 });
    expect(r!.afterTokens).toBeLessThan(50_000);
    expect(s.history).toHaveLength(9);
    expect(isSummary(s.history[0]!)).toBe(true);
    expect(s.history[0]!.content).toContain("goal: fix the build");
    expect(s.history[0]!.content).toContain("user_corrections:\n  - use bun, not npm");
    expect(s.history[1]).toEqual(user("q3"));
    expect(s.compactedAt).toBe(1234);
    expect(completer.requests[0]).toMatchObject({ model: "smol" });
    expect(completer.requests[0]!.prompt).toContain("<owner>\nq1\n</owner>");
    expect(completer.requests[0]!.prompt).toContain("call read");
  });

  test("a second compaction gets the first summary; a short history is not compacted", async () => {
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(3));
    const completer = new FakeCompleter([summary, summary]);
    await compactHistory(s, { completer }, 2);
    expect(await compactHistory(s, { completer }, 2)).toBeUndefined();
    s.history.push(...turns(1));
    await compactHistory(s, { completer }, 2);
    expect(completer.requests[1]!.prompt).toStartWith("<owner>\n<summary>");
  });

  test("a failed call or bad output keeps the history", async () => {
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(3));
    const before = structuredClone(s.history);
    await expect(compactHistory(s, { completer: new FakeCompleter([new Error("down")]) }, 2)).rejects.toThrow("down");
    await expect(compactHistory(s, { completer: new FakeCompleter([{ goal: 1 }]) }, 2)).rejects.toThrow("bad output");
    expect(s.history).toEqual(before);
  });
});

describe("text", () => {
  test("token numbers, the context line and the /compact reply", () => {
    expect([formatTokens(950), formatTokens(82_400), formatTokens(1_000_000), formatTokens(1_500_000)]).toEqual(["950", "82K", "1M", "1.5M"]);
    const s = new Session("s", "assistant", "/w");
    expect(contextLine(s, 1_000_000)).toBeUndefined();
    s.context = { inputTokens: 82_000, cachedTokens: 74_620 };
    expect(contextLine(s, 1_000_000)).toBe("82K / 1M tokens (8%) · 91% cached");
    expect(compactReply(undefined)).toContain("Nothing to compact");
    expect(compactReply({ removed: 8, beforeTokens: 140_000, afterTokens: 12_000, costUsd: 0 })).toBe(
      "Compacted 8 messages into a summary: about 140K → 12K tokens.",
    );
  });
});

describe("ZetaEngine compaction", () => {
  function engine(o: { now: { t: number }; percent?: number; idleHours?: number; script?: ConstructorParameters<typeof FakeProvider>[0] }) {
    const provider = new FakeProvider(o.script ?? [{ text: "ok", usage: { inputTokens: 900, cachedInputTokens: 0, outputTokens: 1 } }]);
    const smol = new FakeCompleter([summary]);
    const events: string[] = [];
    const outputs = new OutputStore();
    const e = new ZetaEngine({
      provider,
      registry: new ToolRegistry(),
      policy: new PolicyEngine(),
      outputs,
      approve: async () => false,
      defaultModel: "base",
      contextWindow: () => 1000,
      sessionLimits: () => ({ compactPercent: o.percent ?? 70, idleHours: o.idleHours ?? 6 }),
      compactor: () => ({ completer: smol, model: "smol" }),
      onCompact: (_s, ev) => events.push(`${ev.why}:${"report" in ev ? ev.report.removed : ev.error}`),
      now: () => o.now.t,
    });
    return { e, provider, smol, events, outputs };
  }

  test("the last request's tokens go to the session; over the limit, the next turn compacts first", async () => {
    const clock = { t: 0 };
    const script = [{ text: "ok", usage: { inputTokens: 900, cachedInputTokens: 600, outputTokens: 1 } }, { text: "ok2" }];
    const { e, provider, events } = engine({ now: clock, script });
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(3));
    await e.runTurn(s, { text: "q4" });
    expect(s.context).toEqual({ inputTokens: 900, cachedTokens: 600 });
    expect(events).toEqual([]);
    await e.runTurn(s, { text: "q5" });
    expect(events).toEqual(["limit:8"]);
    expect(isSummary(provider.requests[1]!.history[0]!)).toBe(true);
  });

  test("above half the limit, old outputs become stubs; no model call", async () => {
    const clock = { t: 0 };
    const { e, provider, smol, outputs } = engine({ now: clock });
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(4));
    s.context = { inputTokens: 400, cachedTokens: 0 };
    await e.runTurn(s, { text: "q5" });
    expect(smol.requests).toHaveLength(0);
    expect((provider.requests[0]!.history[2] as { content: string }).content).toStartWith("[old output of read removed");
    expect(outputs.read("out_1", 1, 1)).toBe("line 0 xx");
  });

  test("after idleHours without a message, the next turn compacts first; once", async () => {
    const clock = { t: 0 };
    const { e, events } = engine({ now: clock, idleHours: 6, script: [{ text: "a" }, { text: "b" }] });
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(3));
    s.lastActive = 0;
    clock.t = 5 * 3_600_000;
    expect(e.idle(s)).toBe(false);
    clock.t = 6 * 3_600_000;
    expect(e.idle(s)).toBe(true);
    await e.runTurn(s, { text: "back" });
    expect(events).toEqual(["idle:4"]);
    expect(e.idle(s)).toBe(false);
  });

  test("a failed compaction is reported and the turn runs", async () => {
    const clock = { t: 0 };
    const provider = new FakeProvider([{ text: "ok" }]);
    const events: string[] = [];
    const e = new ZetaEngine({
      provider,
      registry: new ToolRegistry(),
      policy: new PolicyEngine(),
      outputs: new OutputStore(),
      approve: async () => false,
      defaultModel: "base",
      contextWindow: () => 1000,
      compactor: () => ({ completer: new FakeCompleter([new Error("quota")]) }),
      onCompact: (_s, ev) => events.push("error" in ev ? ev.error : "ok"),
      now: () => clock.t,
    });
    const s = new Session("s", "assistant", "/w");
    s.history.push(...turns(3));
    s.context = { inputTokens: 999, cachedTokens: 0 };
    expect(await e.runTurn(s, { text: "q" })).toMatchObject({ status: "done" });
    expect(events).toEqual(["quota"]);
  });
});
