import { describe, expect, test } from "bun:test";
import type { query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { OutputStore, PolicyEngine, Session, ToolRegistry, type ApprovalRequest } from "@zeta/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";
import { AgentSdkEngine, CORE_PROMPT, contextBlock, MODE_PROMPTS, policyBridge, steerHook, turnPrompt } from "../src";

const registry = new ToolRegistry().register({
  name: "send_message",
  description: "Send a message.",
  args: z.object({ text: z.string() }),
  risk: "external",
  modes: ["assistant"],
  output: { maxLines: 10, keep: "head" },
  run: async () => ({ text: "sent" }),
});

const allowAll = new PolicyEngine([{ tool: "*", decision: "allow" }]);
const signal = new AbortController().signal;

function bridge(approveResult = false) {
  const approvals: ApprovalRequest[] = [];
  const session = new Session("s1", "assistant", process.cwd());
  const b = policyBridge(
    { policy: allowAll, registry, approve: async (r) => (approvals.push(r), approveResult) },
    session,
  );
  const pre = (tool_name: string, tool_input: unknown, tool_use_id = "t1") =>
    b.preToolUse(
      { hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id, session_id: "x", transcript_path: "", cwd: "" } as never,
      tool_use_id,
      { signal },
    );
  return { b, session, approvals, pre };
}

const decision = (out: unknown) => (out as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;

describe("policyBridge", () => {
  test("built-in Bash reading .env asks the owner, and the deny reaches the SDK", async () => {
    const { approvals, pre } = bridge(false);
    expect(decision(await pre("Bash", { command: "cat .env" }))).toBe("deny");
    expect(approvals[0]!.reason).toStartWith("secret file");
  });

  test("built-in Read of a normal file is allowed", async () => {
    const { approvals, pre } = bridge();
    expect(decision(await pre("Read", { file_path: "src/app.ts" }))).toBe("allow");
    expect(approvals).toHaveLength(0);
  });

  test("WebFetch starts guarded mode; then a Zeta external tool asks the owner", async () => {
    const { b, session, approvals, pre } = bridge(true);
    await b.postToolUse({ hook_event_name: "PostToolUse", tool_name: "WebFetch", tool_input: {}, tool_response: "", tool_use_id: "t1" } as never, "t1", { signal });
    expect(session.guarded).toBe(true);
    expect(decision(await pre("mcp__zeta__send_message", { text: "hi" }, "t2"))).toBe("allow");
    expect(approvals[0]!.reason).toStartWith("guarded mode");
  });

  test("canUseTool reuses the hook result and does not ask twice", async () => {
    const { b, approvals, pre } = bridge(true);
    await pre("Bash", { command: "cat .env" }, "t9");
    const r = await b.canUseTool("Bash", { command: "cat .env" }, { signal, toolUseID: "t9" } as never);
    expect(r?.behavior).toBe("allow");
    expect(approvals).toHaveLength(1);
  });
});

describe("steerHook", () => {
  const post = { hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: "", tool_use_id: "t1" } as never;

  test("gives the waiting messages to the model once and keeps them in history", async () => {
    const session = new Session("s1", "assistant", process.cwd());
    const waiting = ["use bun, not npm", "skip the tests"];
    const hook = steerHook(() => waiting.splice(0), session);
    const out = (await hook(post, "t1", { signal })) as { hookSpecificOutput: { additionalContext: string } };
    expect(out.hookSpecificOutput.additionalContext).toContain("use bun, not npm\n\nskip the tests");
    expect(session.history.map((m) => m.content)).toEqual(["use bun, not npm", "skip the tests"]);
    expect(await hook(post, "t2", { signal })).toEqual({});
  });
});

function fakeQuery(messages: unknown[]): typeof query {
  return (async function* () {
    for (const m of messages) yield m;
  }) as unknown as typeof query;
}

const engine = (messages: unknown[]) =>
  new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn: fakeQuery(messages) });

describe("AgentSdkEngine", () => {
  test("maps a success result and keeps the session id for resume", async () => {
    const s = new Session("s1", "assistant", process.cwd());
    const r = await engine([
      { type: "system", subtype: "init", session_id: "abc" },
      { type: "result", subtype: "success", result: "halo", num_turns: 3, total_cost_usd: 0.02, session_id: "abc" },
    ]).runTurn(s, { text: "hi" });
    expect(r).toEqual({ status: "done", text: "halo", steps: 3, costUsd: 0.02 });
    expect(s.engine).toEqual({ sessionId: "abc", costUsd: 0.02 });
    expect(s.history.at(-1)).toMatchObject({ role: "assistant", content: "halo" });
  });

  test("charges only the new cost on a resumed session", async () => {
    const s = new Session("s1", "assistant", process.cwd());
    s.engine = { sessionId: "abc", costUsd: 0.02 };
    const r = await engine([
      { type: "result", subtype: "success", result: "ok", num_turns: 1, total_cost_usd: 0.05, session_id: "abc" },
    ]).runTurn(s, { text: "again" });
    expect(r.costUsd).toBeCloseTo(0.03);
  });

  test("sends the Zeta prompt and the per-turn context; history keeps the owner's text", async () => {
    const calls: { prompt: string; options: { systemPrompt: unknown } }[] = [];
    const queryFn = ((args: (typeof calls)[number]) => {
      calls.push(args);
      return fakeQuery([{ type: "result", subtype: "success", result: "ok", num_turns: 1, total_cost_usd: 0, session_id: "abc" }])(args as never);
    }) as unknown as typeof query;
    const s = new Session("s1", "coding-edit", process.cwd());
    await new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn }).runTurn(s, { text: "fix it" });
    expect(calls[0]!.options.systemPrompt).toBe(CORE_PROMPT);
    expect(calls[0]!.prompt).toStartWith("<context>\nmode: coding-edit\n");
    expect(calls[0]!.prompt).toEndWith("</context>\n\nfix it");
    expect(s.history[0]).toEqual({ role: "user", content: "fix it" });

    const dynamic = () => [{ label: "memory", text: "profile.name: Abdul" }];
    await new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn, dynamic }).runTurn(s, { text: "hi" });
    expect(calls[1]!.prompt).toEndWith("</context>\n\n<memory>\nprofile.name: Abdul\n</memory>\n\nhi");
  });

  test("the skills part goes after the Zeta prompt and stays the same for the session", async () => {
    const calls: { options: { systemPrompt: unknown } }[] = [];
    const queryFn = ((args: (typeof calls)[number]) => {
      calls.push(args);
      return fakeQuery([{ type: "result", subtype: "success", result: "ok", num_turns: 1, total_cost_usd: 0, session_id: "abc" }])(args as never);
    }) as unknown as typeof query;
    let n = 0;
    const skills = () => `\n\n# Skills\n- v${++n}`;
    const e = new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn, skills });
    const s = new Session("s1", "assistant", process.cwd());
    await e.runTurn(s, { text: "a" });
    await e.runTurn(s, { text: "b" });
    await e.runTurn(new Session("s2", "assistant", process.cwd()), { text: "c" });
    expect(calls.map((c) => c.options.systemPrompt)).toEqual([`${CORE_PROMPT}\n\n# Skills\n- v1`, `${CORE_PROMPT}\n\n# Skills\n- v1`, `${CORE_PROMPT}\n\n# Skills\n- v2`]);
  });

  test("images go as one streaming-input message with base64 blocks; history keeps the media", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-img-"));
    try {
      const path = join(dir, "a.png");
      writeFileSync(path, "png bytes");
      const photo = { kind: "image" as const, path, mime: "image/png" };
      const prompts: unknown[] = [];
      const queryFn = ((args: { prompt: unknown }) => {
        prompts.push(args.prompt);
        return fakeQuery([{ type: "result", subtype: "success", result: "a cat", num_turns: 1, total_cost_usd: 0, session_id: "abc" }])(args as never);
      }) as unknown as typeof query;
      const s = new Session("s1", "assistant", process.cwd());
      const e = new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn });
      expect(e.accepts).toEqual({ image: true, video: false, pdf: true });
      const r = await e.runTurn(s, { text: "what is this?", media: [photo] });
      expect(r.text).toBe("a cat");
      const sent: SDKUserMessage[] = [];
      for await (const m of prompts[0] as AsyncIterable<SDKUserMessage>) sent.push(m);
      expect(sent).toHaveLength(1);
      const content = sent[0]!.message.content as { type: string; text?: string; source?: unknown }[];
      expect(content[0]!.type).toBe("text");
      expect(content[0]!.text).toEndWith("</context>\n\nwhat is this?");
      expect(content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("png bytes").toString("base64") } });
      expect(s.history[0]).toEqual({ role: "user", content: "what is this?", media: [photo] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("turnPrompt: text only stays a string; a video is not sent", async () => {
    expect(await turnPrompt("hi")).toBe("hi");
    expect(await turnPrompt("hi", [{ kind: "video", path: "/x.mp4", mime: "video/mp4" }])).toBe("hi");
  });

  test("turnPrompt: a PDF goes as a base64 document block", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-pdf-"));
    try {
      const path = join(dir, "a.pdf");
      writeFileSync(path, "%PDF-1.4 bytes");
      const prompt = await turnPrompt("read it", [{ kind: "document", path, mime: "application/pdf" }]);
      const sent: SDKUserMessage[] = [];
      for await (const m of prompt as AsyncIterable<SDKUserMessage>) sent.push(m);
      expect((sent[0]!.message.content as unknown[])[1]).toEqual({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: Buffer.from("%PDF-1.4 bytes").toString("base64") },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("max turns maps to a budget stop", async () => {
    const s = new Session("s1", "coding-edit", process.cwd());
    const r = await engine([
      { type: "result", subtype: "error_max_turns", num_turns: 40, total_cost_usd: 1, session_id: "abc" },
    ]).runTurn(s, { text: "fix it" });
    expect(r).toMatchObject({ status: "budget", reason: "error_max_turns" });
  });

  test("an abort of the signal stops the query and the turn", async () => {
    const queryFn = ((args: { options: { abortController: AbortController } }) =>
      (async function* () {
        yield { type: "system", subtype: "init", session_id: "abc" };
        await new Promise((r) => args.options.abortController.signal.addEventListener("abort", r));
        throw new Error("aborted");
      })()) as unknown as typeof query;
    const stop = new AbortController();
    const s = new Session("s1", "assistant", process.cwd());
    const turn = new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn }).runTurn(s, { text: "hi" }, stop.signal);
    await Bun.sleep(0);
    stop.abort();
    expect(await turn).toMatchObject({ status: "stopped" });
  });

  test("an aborted signal runs no query", async () => {
    let called = false;
    const queryFn = ((args: never) => ((called = true), fakeQuery([])(args))) as unknown as typeof query;
    const stop = new AbortController();
    stop.abort();
    const r = await new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn }).runTurn(
      new Session("s1", "assistant", process.cwd()),
      { text: "hi" },
      stop.signal,
    );
    expect(r.status).toBe("stopped");
    expect(called).toBe(false);
  });
});

describe("complete", () => {
  const result = (extra: object) => ({ type: "result", subtype: "success", result: "", num_turns: 1, total_cost_usd: 0.002, session_id: "c", ...extra });
  const req = { model: "haiku", effort: "low", system: "Extract.", prompt: "my name is Abdul", schema: { type: "object" } };

  test("no tools, not saved, with the schema; returns the structured output and cost", async () => {
    const calls: { prompt: string; options: Record<string, unknown> }[] = [];
    const queryFn = ((args: (typeof calls)[number]) => {
      calls.push(args);
      return fakeQuery([result({ structured_output: { name: "Abdul" } })])(args as never);
    }) as unknown as typeof query;
    const e = new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn });
    expect(await e.complete(req)).toEqual({ data: { name: "Abdul" }, costUsd: 0.002 });
    expect(calls[0]!.prompt).toBe("my name is Abdul");
    expect(calls[0]!.options).toMatchObject({
      model: "haiku",
      effort: "low",
      tools: [],
      persistSession: false,
      settingSources: [],
      systemPrompt: "Extract.",
      outputFormat: { type: "json_schema", schema: { type: "object" } },
    });
    expect(calls[0]!.options.mcpServers).toBeUndefined();
  });

  test("removes $schema, which the CLI validator rejects", async () => {
    const calls: { options: { outputFormat: { schema: unknown } } }[] = [];
    const queryFn = ((args: (typeof calls)[number]) => {
      calls.push(args);
      return fakeQuery([result({ structured_output: {} })])(args as never);
    }) as unknown as typeof query;
    const e = new AgentSdkEngine({ registry, policy: allowAll, outputs: new OutputStore(), approve: async () => false, queryFn });
    await e.complete({ ...req, schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object" } });
    expect(calls[0]!.options.outputFormat.schema).toEqual({ type: "object" });
  });

  test("an error result or no structured output throws", async () => {
    await expect(engine([result({ subtype: "error_max_structured_output_retries" })]).complete(req)).rejects.toThrow("error_max_structured_output_retries");
    await expect(engine([result({})]).complete(req)).rejects.toThrow("no structured output");
    await expect(engine([]).complete(req)).rejects.toThrow("no result");
  });
});

describe("prompt", () => {
  test("the core prompt has no per-turn values, so the cached prefix stays the same", () => {
    expect(CORE_PROMPT).not.toContain(process.cwd());
    expect(CORE_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  test("context block has mode, role, sender, date, cwd, platform, and guarded only when on", () => {
    const s = new Session("s1", "chat", "/w");
    const block = contextBlock(s, new Date(2026, 9, 25, 9, 5));
    expect(block).toContain(`mode: chat\nmode_role: ${MODE_PROMPTS.chat}\nsender: owner\ndate: 2026-10-25 Sun 09:05 `);
    s.trust = "allowed-sender";
    expect(contextBlock(s)).toContain("sender: allowed-sender");
    s.trust = "owner";
    expect(block).toContain(`cwd: /w\nplatform: ${process.platform}`);
    expect(block).not.toContain("guarded");
    s.guarded = true;
    expect(contextBlock(s)).toContain("guarded: yes");
  });

  test("the date is on the owner's clock", () => {
    const s = new Session("s1", "chat", "/w");
    const block = contextBlock(s, new Date("2026-10-27T03:00:00Z"), "America/New_York");
    expect(block).toContain("date: 2026-10-26 Mon 23:00 -04:00 (America/New_York, the owner's time zone)");
  });
});
