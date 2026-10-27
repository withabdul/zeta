import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, ModelRequest } from "@zeta/core";
import { ALIBABA_BASE_URL, alibabaAccepts, alibabaEfforts, alibabaKey, alibabaProvider, OpenAiProvider, parseJsonAnswer, parseToolCalls, toMessages, toolDefs } from "../src";

type Call = { url: string; init: RequestInit; body: any };

function fakeFetch(answers: (Response | (() => Response))[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const a = answers.shift();
    if (!a) throw new Error("no answer");
    return typeof a === "function" ? a() : a;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const provider = (fetchFn: typeof fetch, key: () => string | undefined = () => "sk-sp-test") =>
  new OpenAiProvider({ baseUrl: "https://api.example/v1", apiKey: key, name: "Test", fetchFn });

const request = (history: Message[]): ModelRequest => ({
  model: "qwen3.8-max",
  prefix: { tools: [{ name: "Read", description: "Read a file.", inputSchema: { $schema: "x", type: "object", properties: {} } }], system: "You are Zeta." },
  dynamic: [{ label: "context", text: "mode: assistant" }],
  history,
  maxOutputTokens: 1000,
});

describe("toMessages", () => {
  test("system first; the per-turn blocks go in front of the last user message only", async () => {
    const out = await toMessages("sys", [{ label: "context", text: "mode: chat" }], [
      { role: "user", content: "first" },
      { role: "assistant", content: "ok", toolCalls: [] },
      { role: "user", content: "second" },
    ]);
    expect(out[0]).toEqual({ role: "system", content: "sys" });
    expect(out[1]).toEqual({ role: "user", content: "first" });
    expect(out[2]).toEqual({ role: "assistant", content: "ok" });
    expect(out[3]).toEqual({ role: "user", content: "<context>\nmode: chat\n</context>\n\nsecond" });
  });

  test("tool calls, tool results and reasoning", async () => {
    const out = await toMessages("sys", [], [
      { role: "user", content: "read it" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "Read", args: { file_path: "a.ts" } }], reasoning: "I must read a.ts" },
      { role: "tool", toolCallId: "c1", name: "Read", content: "1\tx", isError: false },
    ]);
    expect(out[2]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.ts"}' } }],
      reasoning_content: "I must read a.ts",
    });
    expect(out[3]).toEqual({ role: "tool", tool_call_id: "c1", content: "1\tx" });
  });

  test("images go as data URLs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-openai-"));
    const path = join(dir, "a.png");
    writeFileSync(path, Buffer.from([1, 2, 3]));
    const out = await toMessages("sys", [], [{ role: "user", content: "look", media: [{ kind: "image", path, mime: "image/png" }] }]);
    expect(out[1]!.content).toEqual([
      { type: "text", text: "look" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
    ]);
  });
});

describe("parsing", () => {
  test("tool definitions drop $schema", () => {
    expect(toolDefs([{ name: "x", description: "d", inputSchema: { $schema: "s", type: "object" } }])).toEqual([
      { type: "function", function: { name: "x", description: "d", parameters: { type: "object" } } },
    ]);
  });

  test("tool call arguments: JSON, empty, and text that is not JSON", () => {
    const calls = parseToolCalls([
      { id: "a", function: { name: "Read", arguments: '{"file_path":"x"}' } },
      { id: "b", function: { name: "Glob", arguments: "" } },
      { function: { name: "Bash", arguments: "{bad" } },
    ]);
    expect(calls).toEqual([
      { id: "a", name: "Read", args: { file_path: "x" } },
      { id: "b", name: "Glob", args: {} },
      { id: "call_2", name: "Bash", args: "{bad" },
    ]);
  });

  test("JSON answers: plain, fenced, and with text around", () => {
    expect(parseJsonAnswer('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonAnswer('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonAnswer('Here it is: {"a":3} done')).toEqual({ a: 3 });
    expect(() => parseJsonAnswer("no json")).toThrow("no JSON object");
  });
});

describe("OpenAiProvider", () => {
  test("generate sends the request and reads text, tool calls, reasoning and usage", async () => {
    const { fn, calls } = fakeFetch([
      json({
        choices: [
          {
            message: {
              content: "Reading.",
              reasoning_content: "think",
              tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: '{"file_path":"a"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } },
      }),
    ]);
    const r = await provider(fn).generate(request([{ role: "user", content: "hi" }]));
    expect(calls[0]!.url).toBe("https://api.example/v1/chat/completions");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-sp-test");
    expect(calls[0]!.body).toMatchObject({ model: "qwen3.8-max", max_completion_tokens: 1000 });
    expect(calls[0]!.body.tools[0].function.name).toBe("Read");
    expect(calls[0]!.body.messages[1].content).toBe("<context>\nmode: assistant\n</context>\n\nhi");
    expect(r).toEqual({
      text: "Reading.",
      toolCalls: [{ id: "c1", name: "Read", args: { file_path: "a" } }],
      reasoning: "think",
      usage: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20 },
      costUsd: 0,
    });
  });

  test("a cut answer: an error when nothing is left, the text when some is", async () => {
    const cut = (message: object) => json({ choices: [{ message, finish_reason: "length" }] });
    const { fn } = fakeFetch([cut({ content: "", reasoning_content: "long thinking" }), cut({ content: "Part of the answer" }), cut({ content: '{"a":' })]);
    const p = provider(fn);
    await expect(p.generate(request([{ role: "user", content: "hi" }]))).rejects.toThrow("the output limit cut the answer");
    expect((await p.generate(request([{ role: "user", content: "hi" }]))).text).toBe("Part of the answer");
    await expect(p.complete({ model: "m", system: "s", prompt: "p", schema: {} })).rejects.toThrow("complete: Test: the output limit cut the answer");
  });

  test("an HTTP error gives the message of the API", async () => {
    const { fn } = fakeFetch([json({ error: { message: "Incorrect API key provided. ", code: "invalid_api_key" } }, 401)]);
    await expect(provider(fn).generate(request([{ role: "user", content: "hi" }]))).rejects.toThrow("Test: HTTP 401: Incorrect API key provided.");
  });

  test("no key: no request", async () => {
    const { fn, calls } = fakeFetch([]);
    await expect(provider(fn, () => undefined).generate(request([{ role: "user", content: "hi" }]))).rejects.toThrow("no API key");
    expect(calls).toHaveLength(0);
  });

  test("an aborted signal stops the request", async () => {
    const stop = new AbortController();
    stop.abort();
    const fn = (async (_u: string, init: RequestInit) => {
      init.signal?.throwIfAborted();
      return json({});
    }) as unknown as typeof fetch;
    await expect(provider(fn).generate(request([{ role: "user", content: "hi" }]), stop.signal)).rejects.toThrow();
  });

  test("complete puts the schema in the system prompt and parses the JSON answer", async () => {
    const { fn, calls } = fakeFetch([json({ choices: [{ message: { content: '```json\n{"name":"Abdul"}\n```' } }] })]);
    const r = await provider(fn).complete({ model: "qwen3.8-flash", system: "Extract.", prompt: "I am Abdul", schema: { $schema: "s", type: "object" } });
    expect(r).toEqual({ data: { name: "Abdul" }, costUsd: 0 });
    expect(calls[0]!.body.messages[0].content).toContain('Extract.\n\nAnswer with one JSON object');
    expect(calls[0]!.body.messages[0].content).toContain('{"type":"object"}');
    expect(calls[0]!.body.tools).toBeUndefined();
    expect(calls[0]!.body.reasoning_effort).toBeUndefined();
  });

  test("an effort goes as reasoning_effort; no effort sends none", async () => {
    const answer = () => json({ choices: [{ message: { content: '{"a":1}' } }] });
    const { fn, calls } = fakeFetch([answer, answer, answer]);
    const p = provider(fn);
    await p.generate({ ...request([{ role: "user", content: "hi" }]), effort: "low" });
    await p.generate(request([{ role: "user", content: "hi" }]));
    await p.complete({ model: "qwen3.8-flash", effort: "medium", system: "s", prompt: "p", schema: {} });
    expect(calls.map((c) => c.body.reasoning_effort)).toEqual(["low", undefined, "medium"]);
  });

  test("checkKey: a model list or a 404 accepts the key; 401 rejects it", async () => {
    const { fn, calls } = fakeFetch([json({ data: [] }), new Response("", { status: 404 }), new Response("", { status: 401 })]);
    const p = provider(fn);
    expect(await p.checkKey("k1")).toBeUndefined();
    expect(await p.checkKey("k2")).toBeUndefined();
    expect(await p.checkKey("k3")).toBe("key rejected (401)");
    expect(calls[0]!.url).toBe("https://api.example/v1/models");
    expect((calls[2]!.init.headers as Record<string, string>).authorization).toBe("Bearer k3");
  });
});

describe("Alibaba", () => {
  test("Token Plan endpoint in Singapore, without an output limit", async () => {
    const { fn, calls } = fakeFetch([json({ choices: [{ message: { content: "hi" } }] })]);
    await alibabaProvider({ apiKey: () => "k", fetchFn: fn }).generate(request([{ role: "user", content: "hi" }]));
    expect(calls[0]!.url).toBe(`${ALIBABA_BASE_URL}/chat/completions`);
    expect(ALIBABA_BASE_URL).toBe("https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1");
    expect(calls[0]!.body.max_completion_tokens).toBeUndefined();
  });

  test("effort levels per model, from the API reference", () => {
    expect(alibabaEfforts("qwen3.8-max")).toEqual(["low", "medium", "xhigh"]);
    expect(alibabaEfforts("deepseek-v4-pro")).toEqual(["high", "max"]);
    expect(alibabaEfforts("glm-5.3")).toEqual(["low", "high", "max"]);
    expect(alibabaEfforts("qwen3.7-plus")).toEqual([]);
    expect(alibabaEfforts("unknown")).toEqual([]);
  });

  test("images only for vision models", () => {
    expect(alibabaAccepts("qwen3.8-max")).toEqual({ image: true, video: false });
    expect(alibabaAccepts("qwen3.7-max")).toEqual({ image: false, video: false });
    expect(alibabaAccepts("unknown")).toEqual({ image: false, video: false });
  });

  test("ALIBABA_API_KEY wins over the stored key", () => {
    const before = process.env.ALIBABA_API_KEY;
    try {
      delete process.env.ALIBABA_API_KEY;
      expect(alibabaKey(() => "stored")()).toBe("stored");
      process.env.ALIBABA_API_KEY = "env";
      expect(alibabaKey(() => "stored")()).toBe("env");
    } finally {
      if (before === undefined) delete process.env.ALIBABA_API_KEY;
      else process.env.ALIBABA_API_KEY = before;
    }
  });
});
