import { describe, expect, test } from "bun:test";
import { Bot, GrammyError } from "grammy";
import { parseTelegramConversation, safeMarkdown, TelegramAdapter, telegramConversation, telegramTrust, textEvent, textForBot, type TelegramText } from "../src";

const OWNER = 100;
const FRIEND = 200;

const msg = (over: Partial<TelegramText> = {}): TelegramText => ({
  messageId: 7,
  fromId: OWNER,
  chatId: OWNER,
  chatType: "private",
  text: "hello",
  date: 1_700_000_000,
  ...over,
});

describe("telegramTrust", () => {
  test("owner, allowed sender, unknown", () => {
    expect(telegramTrust(OWNER, OWNER, [FRIEND])).toBe("owner");
    expect(telegramTrust(FRIEND, OWNER, [FRIEND])).toBe("allowed-sender");
    expect(telegramTrust(300, OWNER, [FRIEND])).toBeUndefined();
  });
});

describe("textEvent", () => {
  test("owner message becomes a message event", () => {
    const e = textEvent(msg(), OWNER)!;
    expect(e.kind).toBe("message");
    expect(e.channel).toBe("telegram");
    expect(e.sender).toEqual({ id: "100", trust: "owner" });
    expect(e.conversationId).toBe("100");
    expect(e.at).toBe(new Date(1_700_000_000_000).toISOString());
  });

  test("text that starts with / is a command", () => {
    expect(textEvent(msg({ text: "/stop" }), OWNER)!.kind).toBe("command");
  });

  test("unknown senders never reach the model", () => {
    expect(textEvent(msg({ fromId: 300, chatId: 300 }), OWNER, [FRIEND])).toBeUndefined();
  });

  test("group chats that are not on the list are ignored, also for the owner", () => {
    expect(textEvent(msg({ chatId: -5, chatType: "group", addressed: true }), OWNER)).toBeUndefined();
    expect(textEvent(msg({ chatId: -5, chatType: "supergroup", addressed: true }), OWNER, [], [-6])).toBeUndefined();
  });

  test("allowed sender gets allowed-sender trust", () => {
    expect(textEvent(msg({ fromId: FRIEND, chatId: FRIEND }), OWNER, [FRIEND])!.sender.trust).toBe("allowed-sender");
  });

  test("a private chat topic is a separate conversation", () => {
    expect(textEvent(msg({ threadId: 12 }), OWNER)!.conversationId).toBe("100:t12");
  });

  test("a listed group: only messages for the bot, one conversation per topic and sender", () => {
    const group = { chatId: -100, chatType: "supergroup", threadId: 3, addressed: true };
    expect(textEvent(msg({ ...group, addressed: false }), OWNER, [FRIEND], [-100])).toBeUndefined();
    expect(textEvent(msg(group), OWNER, [FRIEND], [-100])!.conversationId).toBe("-100:t3:u100");
    expect(textEvent(msg({ ...group, fromId: FRIEND }), OWNER, [FRIEND], [-100])!.conversationId).toBe("-100:t3:u200");
    expect(textEvent(msg({ ...group, threadId: undefined }), OWNER, [], [-100])!.conversationId).toBe("-100:u100");
    expect(textEvent(msg({ ...group, fromId: 300 }), OWNER, [FRIEND], [-100])).toBeUndefined();
  });
});

describe("telegramConversation", () => {
  test("round trip", () => {
    for (const p of [{ chatId: 100 }, { chatId: 100, threadId: 7 }, { chatId: -1001, userId: 5 }, { chatId: -1001, threadId: 7, userId: 5 }]) {
      expect(parseTelegramConversation(telegramConversation(p))).toEqual(p);
    }
  });
});

describe("TelegramAdapter.send", () => {
  test("the topic of the conversation becomes message_thread_id; the sender part is not sent", async () => {
    const bot = new Bot("1:x");
    const calls: unknown[][] = [];
    bot.api.sendMessage = (async (...a: unknown[]) => void calls.push(a)) as never;
    const adapter = new TelegramAdapter({ token: "1:x", owner: OWNER, bot });
    await adapter.send("-100:t3:u100", { text: "hi" });
    await adapter.send("100", { text: "yo" });
    expect(calls).toEqual([
      [-100, "hi", { message_thread_id: 3 }],
      [100, "yo", {}],
    ]);
  });
});

describe("TelegramAdapter rich text and typing", () => {
  function fake(richFails = false) {
    const bot = new Bot("1:x");
    const calls: unknown[][] = [];
    bot.api.sendMessage = (async (...a: unknown[]) => void calls.push(["plain", ...a])) as never;
    bot.api.sendChatAction = (async (...a: unknown[]) => void calls.push(["action", ...a])) as never;
    bot.api.sendRichMessage = (async (...a: unknown[]) => {
      if (richFails) throw new Error("Bad Request: can't parse rich message");
      calls.push(["rich", ...a]);
    }) as never;
    const lines: string[] = [];
    return { calls, lines, adapter: new TelegramAdapter({ token: "1:x", owner: OWNER, bot, log: (l) => lines.push(l) }) };
  }

  test("Markdown goes as a rich message, in the topic", async () => {
    const { calls, adapter } = fake();
    await adapter.send("-100:t3:u1", { text: "**hi**", markdown: true });
    expect(calls).toEqual([["rich", -100, { markdown: "**hi**" }, { message_thread_id: 3 }]]);
  });

  test("a rejected rich message goes again as plain text, with no escapes", async () => {
    const { calls, lines, adapter } = fake(true);
    await adapter.send("100", { text: "x \\* y", markdown: true });
    expect(calls).toEqual([["plain", 100, "x * y", {}]]);
    expect(lines[0]).toContain("rich message failed");
  });

  test("plain text stays plain; typing goes to the topic", async () => {
    const { calls, adapter } = fake();
    await adapter.send("100", { text: "**raw**" });
    await adapter.typing("100:t5");
    expect(calls).toEqual([
      ["plain", 100, "**raw**", {}],
      ["action", 100, "typing", { message_thread_id: 5 }],
    ]);
  });
});

describe("safeMarkdown", () => {
  test("an image becomes a link, so Telegram does not get the URL", () => {
    expect(safeMarkdown("see ![chart](https://x.test/a.png?d=secret) now")).toBe("see [chart](https://x.test/a.png?d=secret) now");
    expect(safeMarkdown('![](https://x.test/v.mp4 "cap")')).toBe("[https://x.test/v.mp4](https://x.test/v.mp4)");
    expect(safeMarkdown("[link](https://x.test) and **bold**")).toBe("[link](https://x.test) and **bold**");
  });
});

describe("TelegramAdapter polling", () => {
  const apiError = (code: number) => new GrammyError(`Call to 'getUpdates' failed! (${code})`, { ok: false, error_code: code, description: `error ${code}` }, "getUpdates", {});

  test("an error after the start is logged: a conflict polls again, another error stops", async () => {
    const errors = [apiError(409), apiError(401)];
    let starts = 0;
    const bot = {
      on() {},
      catch() {},
      stop: async () => {},
      start: async (o: { onStart: () => void }) => {
        starts++;
        o.onStart();
        await Bun.sleep(0);
        throw errors.shift();
      },
    };
    const lines: string[] = [];
    let stopped: unknown;
    const adapter = new TelegramAdapter({ token: "1:x", owner: OWNER, bot: bot as never, log: (l) => lines.push(l), onStopped: (e) => (stopped = e), conflictRetryMs: 1 });
    await adapter.start(() => {});
    for (let i = 0; i < 20 && !stopped; i++) await Bun.sleep(2);
    expect(starts).toBe(2);
    expect(lines[0]).toContain("conflict");
    expect(lines).toContain("telegram: polling again");
    expect(lines.at(-1)).toContain("polling stopped");
    expect(stopped).toBeInstanceOf(GrammyError);
  });

  test("an error before the start rejects start()", async () => {
    const bot = { on() {}, catch() {}, stop: async () => {}, start: async () => Promise.reject(apiError(401)) };
    const adapter = new TelegramAdapter({ token: "1:x", owner: OWNER, bot: bot as never });
    await expect(adapter.start(() => {})).rejects.toBeInstanceOf(GrammyError);
  });
});

describe("textForBot", () => {
  const me = { id: 999, username: "zeta_bot" };
  const mention = (text: string, offset: number, length: number) => ({ type: "mention" as const, offset, length });
  const command = (length: number) => ({ type: "bot_command" as const, offset: 0, length });

  test("a mention of the bot: the text without the mention", () => {
    expect(textForBot({ text: "@Zeta_Bot what time is it", entities: [mention("@Zeta_Bot", 0, 9)] }, me)).toBe("what time is it");
  });

  test("a mention of another user is not for the bot", () => {
    expect(textForBot({ text: "@other hi", entities: [mention("@other", 0, 6)] }, me)).toBeUndefined();
    expect(textForBot({ text: "hi" }, me)).toBeUndefined();
  });

  test("commands: bare and with the bot's name are for the bot, with another bot's name not", () => {
    expect(textForBot({ text: "/status", entities: [command(7)] }, me)).toBe("/status");
    expect(textForBot({ text: "/new@zeta_bot", entities: [command(13)] }, me)).toBe("/new");
    expect(textForBot({ text: "/new@other_bot", entities: [command(14)] }, me)).toBeUndefined();
  });

  test("a reply to the bot is for the bot; the first message of a topic is not a reply", () => {
    const bot = { id: 999, is_bot: true, first_name: "Zeta" };
    const base = { message_id: 1, date: 0, chat: { id: -100, type: "supergroup" as const, title: "g" } };
    expect(textForBot({ text: "and then?", reply_to_message: { ...base, from: bot } as never }, me)).toBe("and then?");
    const created = { ...base, from: bot, forum_topic_created: { name: "t", icon_color: 0 } };
    expect(textForBot({ text: "hello", reply_to_message: created as never }, me)).toBeUndefined();
  });
});
