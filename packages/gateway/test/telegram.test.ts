import { afterAll, describe, expect, test } from "bun:test";
import { Bot, GrammyError } from "grammy";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileOf,
  MAX_DOWNLOAD_BYTES,
  parseQuestion,
  parseTelegramConversation,
  questionMessage,
  safeMarkdown,
  TelegramAdapter,
  telegramConversation,
  telegramTrust,
  textEvent,
  textForBot,
  type InboundEvent,
  type TelegramText,
} from "../src";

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

describe("fileOf", () => {
  test("the largest photo size; video with its type and name; video note", () => {
    const size = (file_id: string, file_size?: number) => ({ file_id, file_unique_id: file_id, width: 1, height: 1, file_size });
    expect(fileOf({ photo: [size("s", 10), size("l", 99)] })).toEqual({ fileId: "l", kind: "image", mime: "image/jpeg", size: 99 });
    const video = { file_id: "v", file_unique_id: "v", width: 1, height: 1, duration: 3, mime_type: "video/quicktime", file_name: "a.mov", file_size: 5 };
    expect(fileOf({ video })).toEqual({ fileId: "v", kind: "video", mime: "video/quicktime", name: "a.mov", size: 5 });
    expect(fileOf({ video_note: { file_id: "n", file_unique_id: "n", length: 1, duration: 1 } })).toEqual({ fileId: "n", kind: "video", mime: "video/mp4", size: undefined });
    expect(fileOf({})).toBeUndefined();
  });

  test("a document; a photo or video sent as a file keeps its kind", () => {
    const doc = (mime_type?: string, file_name?: string) => ({ document: { file_id: "d", file_unique_id: "d", mime_type, file_name, file_size: 7 } });
    expect(fileOf(doc("application/pdf", "r.pdf"))).toEqual({ fileId: "d", kind: "document", mime: "application/pdf", name: "r.pdf", size: 7 });
    expect(fileOf(doc(undefined, "a.py"))).toMatchObject({ kind: "document", mime: "application/octet-stream" });
    expect(fileOf(doc("image/png", "shot.png"))).toMatchObject({ kind: "image", mime: "image/png" });
    expect(fileOf(doc("video/mp4", "c.mp4"))).toMatchObject({ kind: "video" });
  });
});

describe("questions", () => {
  test("the button data has the question and the sender", () => {
    const m = questionMessage("ab12", "Frames?", "100");
    expect(m.buttons!.map((b) => parseQuestion(b.data))).toEqual([
      { id: "ab12", ok: true, senderId: "100" },
      { id: "ab12", ok: false, senderId: "100" },
    ]);
    expect(parseQuestion("approve:ab12")).toBeUndefined();
  });
});

describe("TelegramAdapter media", () => {
  const dir = mkdtempSync(join(tmpdir(), "zeta-media-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const me = { id: 999, is_bot: true as const, first_name: "Zeta", username: "zeta_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false };
  const user = (id: number) => ({ id, is_bot: false, first_name: "u" });
  const photo = (file_id: string, file_size = 10) => [{ file_id: `${file_id}-small`, file_unique_id: "s", width: 9, height: 9 }, { file_id, file_unique_id: file_id, width: 99, height: 99, file_size }];

  function fake(o: { albumMs?: number; failDownload?: boolean } = {}) {
    const bot = new Bot("1:secret", { botInfo: me as never });
    bot.start = (async (opts: { onStart: () => void }) => {
      opts.onStart();
      await new Promise(() => {});
    }) as never;
    // Every API call stops here, also the calls of a context (each update has its own Api object): no network.
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    bot.api.config.use(async (_prev, method, payload) => {
      calls.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: true } as never;
    });
    const sent = { get texts() { return calls.filter((c) => c.method === "sendMessage").map((c) => String(c.payload.text)); } };
    const downloads: string[] = [];
    const lines: string[] = [];
    const adapter = new TelegramAdapter({
      token: "1:secret",
      owner: OWNER,
      allow: [FRIEND],
      groups: [-100],
      bot,
      mediaDir: dir,
      albumMs: o.albumMs ?? 5,
      log: (l) => lines.push(l),
      download: async (id) => {
        downloads.push(id);
        if (o.failDownload) throw new Error("network down");
        return new TextEncoder().encode(`bytes of ${id}`);
      },
    });
    const events: InboundEvent[] = [];
    let n = 0;
    const send = (message: Record<string, unknown>, chat: Record<string, unknown> = { id: OWNER, type: "private", first_name: "o" }, from = OWNER) =>
      bot.handleUpdate({ update_id: ++n, message: { message_id: n, date: 1_700_000_000, chat, from: user(from), ...message } } as never);
    const settle = async () => {
      for (let i = 0; i < 30; i++) await Bun.sleep(1);
    };
    return { adapter, bot, events, send, settle, calls, sent, downloads, lines, start: () => adapter.start((e) => events.push(e)) };
  }

  test("a photo with a caption: one message event with the saved file", async () => {
    const t = fake();
    await t.start();
    await t.send({ photo: photo("big"), caption: "what is this?" });
    await t.settle();
    expect(t.downloads).toEqual(["big"]);
    expect(t.events).toHaveLength(1);
    const e = t.events[0]!;
    expect(e).toMatchObject({ kind: "message", text: "what is this?", conversationId: "100" });
    expect(e.attachments).toHaveLength(1);
    expect(e.attachments![0]).toMatchObject({ kind: "image", mime: "image/jpeg" });
    expect(readFileSync(e.attachments![0]!.path, "utf8")).toBe("bytes of big");
  });

  test("a document: one event; the saved file keeps the extension of its name", async () => {
    const t = fake();
    await t.start();
    await t.send({ document: { file_id: "doc", file_unique_id: "doc", file_name: "main.py", mime_type: "text/x-python" }, caption: "review" });
    await t.send({ document: { file_id: "big", file_unique_id: "big", file_name: "b.pdf", file_size: MAX_DOWNLOAD_BYTES + 1 } });
    await t.settle();
    expect(t.downloads).toEqual(["doc"]);
    expect(t.events).toHaveLength(1);
    const a = t.events[0]!.attachments![0]!;
    expect(a).toMatchObject({ kind: "document", mime: "text/x-python", name: "main.py" });
    expect(a.path).toEndWith(".py");
    expect(t.sent.texts[0]).toContain("The document is too big");
  });

  test("a caption that starts with / is not a command", async () => {
    const t = fake();
    await t.start();
    await t.send({ photo: photo("p"), caption: "/new" });
    await t.settle();
    expect(t.events[0]!.kind).toBe("message");
  });

  test("an unknown sender: no download, no event", async () => {
    const t = fake();
    await t.start();
    await t.send({ photo: photo("x") }, { id: 300, type: "private", first_name: "x" }, 300);
    await t.settle();
    expect(t.downloads).toEqual([]);
    expect(t.events).toEqual([]);
  });

  test("a group photo only when it is for the bot", async () => {
    const t = fake();
    await t.start();
    const group = { id: -100, type: "supergroup", title: "g" };
    await t.send({ photo: photo("a"), caption: "my cat" }, group);
    await t.send({ photo: photo("b"), caption: "@zeta_bot my cat", caption_entities: [{ type: "mention", offset: 0, length: 9 }] }, group);
    await t.settle();
    expect(t.downloads).toEqual(["b"]);
    expect(t.events.map((e) => [e.text, e.conversationId])).toEqual([["my cat", "-100:u100"]]);
  });

  test("a file larger than 20 MB: a notice and no event", async () => {
    const t = fake();
    await t.start();
    await t.send({ video: { file_id: "v", file_unique_id: "v", width: 1, height: 1, duration: 9, file_size: MAX_DOWNLOAD_BYTES + 1 } });
    await t.settle();
    expect(t.downloads).toEqual([]);
    expect(t.events).toEqual([]);
    expect(t.sent.texts[0]).toContain("too big");
  });

  test("a failed download: a notice; the log has no token", async () => {
    const t = fake({ failDownload: true });
    await t.start();
    await t.send({ photo: photo("p") });
    await t.settle();
    expect(t.events).toEqual([]);
    expect(t.sent.texts[0]).toContain("could not get the photo");
    expect(t.lines.join("\n")).not.toContain("secret");
  });

  test("an album becomes one event with all files and the caption", async () => {
    const t = fake();
    await t.start();
    await t.send({ photo: photo("one"), media_group_id: "g1", caption: "trip" });
    await t.send({ photo: photo("two"), media_group_id: "g1" });
    await t.settle();
    expect(t.events).toHaveLength(1);
    expect(t.events[0]!.text).toBe("trip");
    expect(t.events[0]!.attachments!.map((a) => readFileSync(a.path, "utf8"))).toEqual(["bytes of one", "bytes of two"]);
  });

  test("a text after a photo waits for the photo's download", async () => {
    const t = fake({ albumMs: 20 });
    await t.start();
    await t.send({ photo: photo("one"), media_group_id: "g2" });
    await t.send({ text: "and this one?" });
    await t.settle();
    expect(t.events.map((e) => e.text)).toEqual(["", "and this one?"]);
  });

  test("a question answer: only from the asked sender", async () => {
    const t = fake();
    await t.start();
    const press = (from: number, data: string) =>
      t.bot.handleUpdate({
        update_id: 900 + from,
        callback_query: { id: `cb${from}`, from: user(from), chat_instance: "x", data, message: { message_id: 5, date: 0, chat: { id: OWNER, type: "private", first_name: "o" } } },
      } as never);
    await press(FRIEND, "q:yes:ab12:100");
    await press(OWNER, "q:yes:ab12:100");
    expect(t.calls.filter((c) => c.method === "answerCallbackQuery").map((c) => c.payload.text)).toEqual(["This question is not for you.", "Yes"]);
    // The buttons go only after the asked sender's answer.
    expect(t.calls.filter((c) => c.method === "editMessageReplyMarkup")).toHaveLength(1);
    expect(t.events).toMatchObject([{ kind: "answer", answer: { id: "ab12", ok: true }, sender: { id: "100" }, conversationId: "100" }]);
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

  test("a photo caption: same rules as text", () => {
    expect(textForBot({ caption: "@zeta_bot what is this", caption_entities: [mention("@zeta_bot", 0, 9)] }, me)).toBe("what is this");
    expect(textForBot({ caption: "my cat" }, me)).toBeUndefined();
  });

  test("a reply to the bot is for the bot; the first message of a topic is not a reply", () => {
    const bot = { id: 999, is_bot: true, first_name: "Zeta" };
    const base = { message_id: 1, date: 0, chat: { id: -100, type: "supergroup" as const, title: "g" } };
    expect(textForBot({ text: "and then?", reply_to_message: { ...base, from: bot } as never }, me)).toBe("and then?");
    const created = { ...base, from: bot, forum_topic_created: { name: "t", icon_color: 0 } };
    expect(textForBot({ text: "hello", reply_to_message: created as never }, me)).toBeUndefined();
  });
});
