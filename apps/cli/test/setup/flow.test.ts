import { describe, expect, test } from "bun:test";
import type { CliConfig } from "@zeta/config";
import { runSetup, SECTIONS, type SetupDeps, type TelegramCheck } from "../../src/setup/flow";
import type { Option, Prompter, TextOptions } from "../../src/setup/prompter";
import { checkTelegram } from "../../src/setup/telegram";
import type { ProviderModel, ProviderState } from "../../src/providers/providers";

const models: ProviderModel[] = [
  { value: "default", label: "Default", id: "default" },
  { value: "sonnet", label: "Sonnet", id: "claude-sonnet-x", effort: ["low", "high"] },
  { value: "haiku", label: "Haiku", id: "claude-haiku-x" },
];

/** Answers in order. A string is the answer of a question whose text contains it: [match, answer]. */
function script(answers: [string, unknown][]) {
  const asked: string[] = [];
  const said: string[] = [];
  const next = (question: string, o?: { validate?: TextOptions["validate"] }) => {
    asked.push(question);
    const [match, answer] = answers.shift() ?? ["", undefined];
    if (!question.includes(match)) throw new Error(`asked "${question}", expected "${match}"`);
    if (typeof answer === "string") {
      const error = o?.validate?.(answer);
      if (error) throw new Error(`"${answer}" fails validation of "${question}": ${error}`);
    }
    return answer;
  };
  const ask: Prompter = {
    select: async <T>(q: string, options: Option<T>[]) => {
      const pick = next(q) as string | number | boolean | undefined;
      const found = typeof pick === "number" ? options[pick] : options.find((o) => o.label === pick || o.value === pick);
      if (!found) throw new Error(`no option "${String(pick)}" in "${q}"`);
      return found.value;
    },
    confirm: async (q) => next(q) as boolean,
    text: async (q, o) => next(q, o) as string,
    say: (t) => void said.push(t),
  };
  return { ask, asked, said, left: () => answers.length };
}

function deps({ state, config, answers, ...over }: Partial<SetupDeps> & { state?: ProviderState; answers: [string, unknown][] }) {
  const s = script(answers);
  const calls: string[] = [];
  const saved: CliConfig[] = [];
  const keys: [string, string | undefined][] = [];
  const d: SetupDeps = {
    ask: s.ask,
    provider: {
      id: "anthropic",
      name: "Anthropic",
      keyEnv: "ANTHROPIC_API_KEY",
      keyUrl: "example.test/keys",
      load: async () => state ?? { kind: "ready", auth: "login", models },
      checkKey: async (k) => (k === "good" ? undefined : "key rejected (401)"),
      setKey: (k) => void calls.push(`setKey ${k}`),
    },
    config: config ?? {},
    keys: {},
    setRole: (role, value, provider, effort) => void calls.push(`role ${role} ${provider}/${value} ${effort ?? "-"}`),
    clearRole: (role) => void calls.push(`clear ${role}`),
    saveConfig: (c) => void saved.push(c),
    saveKey: (p, k) => void keys.push([p, k]),
    checkTelegram: async (t): Promise<TelegramCheck> => (t === "123:abc" ? { username: "zeta_bot" } : { error: "token rejected" }),
    ...over,
  };
  return { d, s, calls, saved, keys };
}

describe("minimal setup", () => {
  test("keeps the sign-in, picks a model with an effort, sets the memory writer", async () => {
    const { d, s, calls, saved } = deps({ answers: [["is ready", "Keep it"], ["Default model", "Sonnet"], ["Effort", "high"], ["memory writer", true]] });
    const out = await runSetup("minimal", d);
    expect(calls).toEqual(["role default anthropic/sonnet high"]);
    expect(saved).toEqual([{ memoryAuto: true }]);
    expect(out).toEqual(["Anthropic: login", "default model: Sonnet · effort high", "memory writer: on"]);
    expect(s.left()).toBe(0);
  });

  test("with more providers, the provider step asks which one; the next steps use it", async () => {
    const qwen: ProviderModel[] = [{ value: "qwen3.8-max", label: "Qwen3.8 Max", id: "qwen3.8-max" }];
    const { d, s, calls, keys } = deps({ answers: [["Model provider", "Alibaba Model Studio"], ["API key", "sk-sp-1"], ["Default model", "Qwen3.8 Max"], ["memory writer", false]] });
    let loads = 0;
    const alibaba = {
      ...d.provider,
      id: "alibaba",
      name: "Alibaba Model Studio",
      load: async (): Promise<ProviderState> => (loads++ === 0 ? { kind: "no-key" } : { kind: "ready", auth: "stored key", models: qwen }),
      checkKey: async () => undefined,
    };
    d.providers = [d.provider, alibaba];
    const out = await runSetup("minimal", d);
    expect(keys).toEqual([["alibaba", "sk-sp-1"]]);
    expect(calls).toContain("role default alibaba/qwen3.8-max -");
    expect(out[0]).toBe("Alibaba Model Studio: stored key");
    expect(s.left()).toBe(0);
  });

  test("a model without effort levels asks no effort", async () => {
    const { d, s } = deps({ answers: [["is ready", "Keep it"], ["Default model", "Haiku"], ["memory writer", false]] });
    await runSetup("minimal", d);
    expect(s.asked).not.toContain("Effort of Haiku");
  });

  test("without a sign-in it checks the key, stores it and loads the models again", async () => {
    let loads = 0;
    const { d, calls, keys, s } = deps({
      answers: [["API key", "bad"], ["API key", "good"], ["Default model", "Haiku"], ["memory writer", false]],
    });
    d.provider.load = async () => (loads++ === 0 ? { kind: "no-key" } : { kind: "ready", auth: "stored key", models });
    const out = await runSetup("minimal", d);
    expect(keys).toEqual([["anthropic", "good"]]);
    expect(calls).toContain("setKey good");
    expect(s.said).toContain("key rejected (401)");
    expect(out[0]).toBe("Anthropic: stored key");
  });

  test("an empty key skips the sign-in and the model step", async () => {
    const { d, calls, s } = deps({ state: { kind: "no-key" }, answers: [["API key", ""], ["memory writer", false]] });
    const out = await runSetup("minimal", d);
    expect(calls).toEqual([]);
    expect(out[0]).toContain("no sign-in yet");
    expect(s.left()).toBe(0);
  });

  test("the saved model and effort are the first choice", async () => {
    const config: CliConfig = { model: "sonnet", efforts: { "anthropic/sonnet": "low" } };
    const picked: Record<string, number> = {};
    const { d } = deps({ config, answers: [] });
    d.ask = {
      ...d.ask,
      select: async <T>(q: string, options: Option<T>[], initial = 0) => {
        picked[q] = initial;
        return options[initial]!.value;
      },
      confirm: async () => false,
    };
    await runSetup("minimal", d);
    expect(picked["Default model (the main agent)"]).toBe(1);
    expect(picked["Effort of Sonnet"]).toBe(1);
  });
});

describe("full setup", () => {
  test("roles: a model for smol; an old vision role gets no question", async () => {
    const config = { roles: { vision: { provider: "anthropic", model: "haiku" } } } as CliConfig;
    const { d, calls, saved } = deps({
      config,
      answers: [
        ["is ready", "Keep it"],
        ["Default model", "Haiku"],
        ["smol model", "Sonnet"],
        ["Effort", "low"],
        ["memory writer", false],
        ["Steer", false],
        ["Telegram", false],
        ["scheduler", false],
      ],
    });
    await runSetup("full", d);
    expect(calls).toEqual(["role default anthropic/haiku -", "role smol anthropic/sonnet low"]);
    expect(saved).toEqual([{ memoryAuto: false }, { steer: false }]);
  });

  test("roles: the default model again clears smol", async () => {
    const { d, calls } = deps({
      config: { roles: { smol: { provider: "anthropic", model: "sonnet" } } },
      answers: [["is ready", "Keep it"], ["Default model", "Haiku"], ["smol model", "Same as the default model"], ["memory", false], ["Steer", false], ["Telegram", false], ["scheduler", false]],
    });
    await runSetup("full", d);
    expect(calls).toEqual(["role default anthropic/haiku -", "clear smol"]);
  });

  test("telegram: checks the token, then saves the key and the settings", async () => {
    const { d, saved, keys, s } = deps({
      answers: [
        ["is ready", "Keep it"],
        ["Default model", "Haiku"],
        ["smol model", "Same as the default model"],
        ["memory writer", false],
        ["Steer", true],
        ["Telegram channel", true],
        ["Bot token", "wrong"],
        ["Bot token", "123:abc"],
        ["user ID", "42"],
        ["allowed senders", "7, 8"],
        ["groups", "-1001234, -55"],
        ["Work folder", ""],
        ["scheduler", false],
      ],
    });
    const out = await runSetup("full", d);
    expect(keys).toEqual([["telegram", "123:abc"]]);
    expect(saved).toContainEqual({ telegram: { owner: 42, allow: [7, 8], groups: [-1001234, -55] } });
    expect(s.said).toContain("bot @zeta_bot");
    expect(out).toContain("telegram: owner 42 · 2 allowed senders · 2 groups");
  });

  test("telegram: a stored token can stay, and an empty token skips it", async () => {
    const kept = deps({
      config: { telegram: { owner: 5, cwd: "D:/work" } },
      answers: [["is ready", "Keep it"], ["Default model", "Haiku"], ["smol", 0], ["memory", false], ["Steer", true], ["Telegram", true], ["bot token is stored", "Keep it"], ["user ID", "5"], ["allowed", ""], ["groups", ""], ["Work folder", "D:/work"], ["scheduler", false]],
    });
    kept.d.keys = { telegram: "123:abc" };
    await runSetup("full", kept.d);
    expect(kept.keys).toEqual([]);
    expect(kept.saved).toContainEqual({ telegram: { owner: 5, cwd: "D:/work" } });

    const skipped = deps({ answers: [["is ready", "Keep it"], ["Default model", "Haiku"], ["smol", 0], ["memory", false], ["Steer", true], ["Telegram", true], ["Bot token", ""], ["scheduler", false]] });
    const out = await runSetup("full", skipped.d);
    expect(out).toContain("telegram: skipped");
    expect(skipped.keys).toEqual([]);
  });

  test("scheduler: the answers become numbers, quiet hours are a pair", async () => {
    const { d, saved } = deps({
      config: { scheduler: { maxPerHour: 9 } },
      answers: [
        ["is ready", "Keep it"],
        ["Default model", "Haiku"],
        ["smol", 0],
        ["memory", false],
        ["Steer", true],
        ["Telegram", false],
        ["scheduler defaults", true],
        ["start", "23:30"],
        ["end", "06:00"],
        ["per hour", "3"],
        ["digest", "45"],
        ["heartbeats", "0"],
      ],
    });
    const out = await runSetup("full", d);
    expect(saved).toContainEqual({ scheduler: { maxPerHour: 3, quietHours: { start: "23:30", end: "06:00" }, digestMinutes: 45, heartbeatMinutes: 0 } });
    expect(out.at(-1)).toBe("scheduler: quiet 23:30–06:00 · 3/hour · digest 45 min · heartbeat off");
  });
});

describe("sections", () => {
  test("one section asks only its own questions, without a sign-in step", async () => {
    const { d, s, calls } = deps({ answers: [["Default model", "Sonnet"], ["Effort", "low"]] });
    const out = await runSetup(["model"], d);
    expect(s.asked).toEqual(["Default model (the main agent)", "Effort of Sonnet"]);
    expect(calls).toEqual(["role default anthropic/sonnet low"]);
    expect(out).toEqual(["default model: Sonnet · effort low"]);
  });

  test("sections run in the fixed order, whatever the order given", async () => {
    const { d, s } = deps({ answers: [["memory writer", true], ["Steer", false]] });
    await runSetup(["steer", "memory"], d);
    expect(s.asked.map((q) => q.split(" ")[0])).toEqual(["Run", "Steer:"]);
  });

  test("model and roles without a sign-in say what to run", async () => {
    const { d, s, calls } = deps({ state: { kind: "no-key" }, answers: [] });
    await runSetup(["model", "roles"], d);
    expect(calls).toEqual([]);
    expect(s.said.filter((t) => t.includes("zeta setup provider"))).toHaveLength(2);
  });

  test("gateway and scheduler alone", async () => {
    const { d, saved } = deps({ answers: [["Telegram channel", false], ["scheduler defaults", false]] });
    await runSetup(["gateway", "scheduler"], d);
    expect(saved).toEqual([]);
  });

  test("full runs every section", () => {
    expect(SECTIONS).toEqual(["provider", "model", "roles", "memory", "steer", "gateway", "scheduler"]);
  });
});

describe("checkTelegram", () => {
  const reply = (status: number, body: object) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  test("names the bot", async () => {
    expect(await checkTelegram("t", reply(200, { ok: true, result: { username: "zeta_bot" } }))).toEqual({ username: "zeta_bot" });
  });

  test("a rejected token and a network error are errors", async () => {
    expect(await checkTelegram("t", reply(401, { ok: false, description: "Unauthorized" }))).toEqual({ error: "token rejected" });
    const down = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await checkTelegram("t", down)).toEqual({ error: "check failed: offline" });
  });
});
