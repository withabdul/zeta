import type { Trust } from "@zeta/core";
import { Bot, GrammyError, InlineKeyboard } from "grammy";
import type { Message } from "grammy/types";
import { parseApproval } from "./approvals";
import { splitText } from "./split";
import type { ChannelAdapter, InboundEvent, OutboundMessage } from "./types";

// Telegram channel (06, D10) with long polling. Private chats, and groups on the owner's list.
// Topics (forum groups, private chats with topics) are separate conversations.

export interface TelegramOptions {
  token: string;
  /** Telegram user ID of the owner. */
  owner: number;
  /** User IDs of allowed senders (D2). */
  allow?: number[];
  /** Chat IDs of groups where Zeta answers when a message is for the bot. */
  groups?: number[];
  /** Test seam. */
  bot?: Bot;
  log?: (line: string) => void;
  /** Polling stopped after the start and does not come back (example: the token is not valid). */
  onStopped?: (error: unknown) => void;
  /** Wait before polling again after a conflict. Test seam. */
  conflictRetryMs?: number;
}

/** What the adapter reads from a Telegram message. */
export interface TelegramText {
  messageId: number;
  fromId: number;
  chatId: number;
  chatType: string;
  text: string;
  /** Unix seconds. */
  date: number;
  /** Topic of a forum group or of a private chat with topics. Undefined = no topic. */
  threadId?: number;
  /** Groups: the message mentions the bot, replies to it, or is a command for it. */
  addressed?: boolean;
}

/** Where a Telegram conversation is. */
export interface TelegramPlace {
  chatId: number;
  threadId?: number;
  /** Groups: the sender. Each sender has a separate session (05). */
  userId?: number;
}

const MAX_LENGTH = 4096;
/** Rich message limit. JavaScript length counts UTF-16 units, so a part is never more than this in characters. */
const RICH_MAX_LENGTH = 32_768;
const CONFLICT_RETRY_MS = 15_000;

/** Conversation ID: "<chat>", then ":t<topic>" and ":u<sender>" when they apply. A private chat with no topic keeps the old ID. */
export function telegramConversation(p: TelegramPlace): string {
  return [String(p.chatId), p.threadId && `t${p.threadId}`, p.userId && `u${p.userId}`].filter(Boolean).join(":");
}

export function parseTelegramConversation(id: string): TelegramPlace {
  const [chat, ...rest] = id.split(":");
  const p: TelegramPlace = { chatId: Number(chat) };
  for (const part of rest) {
    if (part.startsWith("t")) p.threadId = Number(part.slice(1));
    if (part.startsWith("u")) p.userId = Number(part.slice(1));
  }
  return p;
}

/** Trust of a Telegram user. Undefined = unknown sender. */
export function telegramTrust(userId: number, owner: number, allow: number[] = []): Trust | undefined {
  if (userId === owner) return "owner";
  return allow.includes(userId) ? "allowed-sender" : undefined;
}

const isGroup = (chatType: string) => chatType === "group" || chatType === "supergroup";

/**
 * The event for a text message, or undefined when the message must not reach the model:
 * an unknown sender (05), a group that is not on the list, or a group message that is not for the bot.
 */
export function textEvent(m: TelegramText, owner: number, allow?: number[], groups: number[] = []): InboundEvent | undefined {
  const trust = telegramTrust(m.fromId, owner, allow);
  if (!trust) return undefined;
  const group = isGroup(m.chatType);
  if (group ? !groups.includes(m.chatId) || !m.addressed : m.chatType !== "private") return undefined;
  return {
    id: `telegram:${m.chatId}:${m.messageId}`,
    kind: m.text.startsWith("/") ? "command" : "message",
    channel: "telegram",
    sender: { id: String(m.fromId), trust },
    // In a group, the owner's session and a guest's session never mix.
    conversationId: telegramConversation({ chatId: m.chatId, threadId: m.threadId, userId: group ? m.fromId : undefined }),
    text: m.text,
    at: new Date(m.date * 1000).toISOString(),
  };
}

/**
 * Groups: the text without the bot's @username when the message is for the bot, else undefined.
 * For the bot: a mention, a reply to the bot, or a command with no @username or with the bot's.
 */
export function textForBot(m: Pick<Message, "text" | "entities" | "reply_to_message">, me: { id: number; username: string }): string | undefined {
  const text = m.text ?? "";
  const name = `@${me.username}`.toLowerCase();
  let addressed = false;
  for (const e of m.entities ?? []) {
    const part = text.slice(e.offset, e.offset + e.length).toLowerCase();
    if (e.type === "mention" && part === name) addressed = true;
    if (e.type === "bot_command" && e.offset === 0) {
      const at = part.indexOf("@");
      // A command for another bot.
      if (at >= 0 && part.slice(at) !== name) return undefined;
      addressed = true;
    }
  }
  // In a topic, a message with no reply has the topic's first message as reply_to_message.
  const reply = m.reply_to_message;
  if (reply && reply.from?.id === me.id && !reply.forum_topic_created) addressed = true;
  if (!addressed) return undefined;
  return text.replace(new RegExp(`@${me.username}\\b`, "gi"), "").replace(/\s+/g, " ").trim();
}

/** The topic of a message, or undefined. message_thread_id alone is not a topic: a reply in a normal group has it too. */
const topicOf = (m: Pick<Message, "is_topic_message" | "message_thread_id">) => (m.is_topic_message ? m.message_thread_id : undefined);

export class TelegramAdapter implements ChannelAdapter {
  readonly channel = "telegram";
  readonly capabilities = { markdown: true, maxLength: MAX_LENGTH, buttons: true, files: false };
  private readonly bot: Bot;
  private readonly log: (line: string) => void;
  private stopped = false;
  private retry?: ReturnType<typeof setTimeout>;

  constructor(private readonly o: TelegramOptions) {
    this.bot = o.bot ?? new Bot(o.token);
    this.log = o.log ?? (() => {});
  }

  /** Resolves when long polling starts. Unknown senders get no reply. */
  start(onEvent: (e: InboundEvent) => void): Promise<void> {
    const { bot, o } = this;
    bot.on("message:text", (ctx) => {
      const m = ctx.message;
      const group = isGroup(ctx.chat.type);
      const forBot = group ? textForBot(m, ctx.me) : m.text;
      const e = textEvent(
        {
          messageId: m.message_id,
          fromId: ctx.from.id,
          chatId: ctx.chat.id,
          chatType: ctx.chat.type,
          text: forBot ?? m.text,
          date: m.date,
          threadId: topicOf(m),
          addressed: forBot !== undefined,
        },
        o.owner,
        o.allow,
        o.groups,
      );
      if (e) onEvent(e);
      // A message on a listed group that is not for the bot is normal: no log line.
      else if (!(group && o.groups?.includes(ctx.chat.id) && forBot === undefined)) this.log(`ignored message from user ${ctx.from.id} in ${ctx.chat.type} chat ${ctx.chat.id}`);
    });
    bot.on("callback_query:data", async (ctx) => {
      const approval = parseApproval(ctx.callbackQuery.data);
      const trust = telegramTrust(ctx.from.id, o.owner, o.allow);
      await ctx.answerCallbackQuery(approval && trust === "owner" ? { text: approval.ok ? "Approved" : "Denied" } : undefined);
      if (!approval || !trust) return;
      // Remove the buttons so the request cannot be answered twice.
      await ctx.editMessageReplyMarkup().catch(() => {});
      // An answer that comes too late goes back to the chat and topic of the buttons.
      const m = ctx.callbackQuery.message;
      const place = m ? { chatId: m.chat.id, threadId: "is_topic_message" in m ? topicOf(m) : undefined } : { chatId: ctx.from.id };
      onEvent({
        id: `telegram:callback:${ctx.callbackQuery.id}`,
        kind: "approval",
        channel: this.channel,
        sender: { id: String(ctx.from.id), trust },
        conversationId: telegramConversation(place),
        approval,
        at: new Date().toISOString(),
      });
    });
    bot.catch((err) => this.log(`telegram update ${err.ctx.update.update_id} failed: ${err.error instanceof Error ? err.error.message : String(err.error)}`));

    return new Promise((resolve, reject) => this.poll(resolve, reject));
  }

  /**
   * Long polling. After the start, grammY stops on a 401 or 409 error. Without a log line here,
   * the daemon looks normal but gets no messages.
   */
  private poll(onStart: () => void, onError: (e: unknown) => void) {
    let running = false;
    this.bot
      .start({
        onStart: () => {
          running = true;
          onStart();
        },
      })
      .catch((e) => {
        if (!running) return onError(e);
        if (this.stopped) return;
        // 409: another process polls with this token. After a restart, the old long poll can stay up to 30 s.
        if (e instanceof GrammyError && e.error_code === 409) {
          const ms = this.o.conflictRetryMs ?? CONFLICT_RETRY_MS;
          this.log(`telegram: conflict, another process gets the updates of this bot (${e.description}). Retry in ${ms / 1000} s`);
          this.retry = setTimeout(() => this.poll(() => this.log("telegram: polling again"), (err) => this.fail(err)), ms);
          return;
        }
        this.fail(e);
      });
  }

  private fail(e: unknown) {
    this.log(`telegram: polling stopped: ${e instanceof Error ? e.message : String(e)}`);
    this.o.onStopped?.(e);
  }

  async send(conversationId: string, msg: OutboundMessage): Promise<void> {
    const { chatId, threadId } = parseTelegramConversation(conversationId);
    const where = threadId ? { message_thread_id: threadId } : {};
    if (msg.markdown) {
      // Telegram parses the Markdown (rich message). If it rejects the first part, the plain text goes.
      const parts = splitText(safeMarkdown(msg.text), RICH_MAX_LENGTH);
      let sent = 0;
      try {
        for (const [i, part] of parts.entries()) {
          await this.bot.api.sendRichMessage(chatId, { markdown: part }, { ...where, ...markupOf(msg, i === parts.length - 1) });
          sent++;
        }
        return;
      } catch (e) {
        // A part went already: plain text now would show it two times.
        if (sent) throw e;
        this.log(`telegram: rich message failed, plain text goes: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const parts = splitText(msg.markdown ? unescapeMarkdown(msg.text) : msg.text, MAX_LENGTH);
    for (const [i, part] of parts.entries()) {
      await this.bot.api.sendMessage(chatId, part, { ...where, ...markupOf(msg, i === parts.length - 1) });
    }
  }

  async typing(conversationId: string): Promise<void> {
    const { chatId, threadId } = parseTelegramConversation(conversationId);
    await this.bot.api.sendChatAction(chatId, "typing", threadId ? { message_thread_id: threadId } : {});
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retry);
    await this.bot.stop();
  }
}

/** The buttons go on the last part only. */
function markupOf(msg: OutboundMessage, last: boolean): { reply_markup?: InlineKeyboard } {
  if (!last || !msg.buttons?.length) return {};
  const kb = new InlineKeyboard();
  for (const b of msg.buttons) kb.text(b.label, b.data);
  return { reply_markup: kb };
}

/** Plain text of Markdown with escapes (`\*`): the escapes go. Other Markdown stays as it is. */
export const unescapeMarkdown = (text: string) => text.replace(/\\([\\`*_~|=[\]()#<>$!+\-.{}])/g, "$1");

/**
 * Model Markdown for a rich message. An image `![alt](url)` makes Telegram get the URL and attach the file:
 * injected text could put private data in that URL (05). It becomes a normal link, which the owner must open.
 */
export function safeMarkdown(text: string): string {
  return text.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_m, alt: string, url: string) => `[${alt.trim() || url}](${url})`);
}
