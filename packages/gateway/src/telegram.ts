import type { Trust } from "@zeta/core";
import { Bot, InlineKeyboard } from "grammy";
import { parseApproval } from "./approvals";
import { splitText } from "./split";
import type { ChannelAdapter, InboundEvent, OutboundMessage } from "./types";

// Telegram channel (06, D10) with long polling. Private chats only.

export interface TelegramOptions {
  token: string;
  /** Telegram user ID of the owner. */
  owner: number;
  /** User IDs of allowed senders (D2). */
  allow?: number[];
  /** Test seam. */
  bot?: Bot;
  log?: (line: string) => void;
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
}

const MAX_LENGTH = 4096;

/** Trust of a Telegram user. Undefined = unknown sender. */
export function telegramTrust(userId: number, owner: number, allow: number[] = []): Trust | undefined {
  if (userId === owner) return "owner";
  return allow.includes(userId) ? "allowed-sender" : undefined;
}

/**
 * The event for a text message, or undefined when the message must not reach the model:
 * an unknown sender (05) or a chat that is not private.
 */
export function textEvent(m: TelegramText, owner: number, allow?: number[]): InboundEvent | undefined {
  const trust = telegramTrust(m.fromId, owner, allow);
  if (!trust || m.chatType !== "private") return undefined;
  return {
    id: `telegram:${m.chatId}:${m.messageId}`,
    kind: m.text.startsWith("/") ? "command" : "message",
    channel: "telegram",
    sender: { id: String(m.fromId), trust },
    conversationId: String(m.chatId),
    text: m.text,
    at: new Date(m.date * 1000).toISOString(),
  };
}

export class TelegramAdapter implements ChannelAdapter {
  readonly channel = "telegram";
  readonly capabilities = { markdown: false, maxLength: MAX_LENGTH, buttons: true, files: false };
  private readonly bot: Bot;
  private readonly log: (line: string) => void;

  constructor(private readonly o: TelegramOptions) {
    this.bot = o.bot ?? new Bot(o.token);
    this.log = o.log ?? (() => {});
  }

  /** Resolves when long polling starts. Unknown senders get no reply. */
  start(onEvent: (e: InboundEvent) => void): Promise<void> {
    const { bot, o } = this;
    bot.on("message:text", (ctx) => {
      const e = textEvent(
        { messageId: ctx.message.message_id, fromId: ctx.from.id, chatId: ctx.chat.id, chatType: ctx.chat.type, text: ctx.message.text, date: ctx.message.date },
        o.owner,
        o.allow,
      );
      if (e) onEvent(e);
      else this.log(`ignored message from user ${ctx.from.id} in ${ctx.chat.type} chat ${ctx.chat.id}`);
    });
    bot.on("callback_query:data", async (ctx) => {
      const approval = parseApproval(ctx.callbackQuery.data);
      const trust = telegramTrust(ctx.from.id, o.owner, o.allow);
      await ctx.answerCallbackQuery(approval && trust === "owner" ? { text: approval.ok ? "Approved" : "Denied" } : undefined);
      if (!approval || !trust) return;
      // Remove the buttons so the request cannot be answered twice.
      await ctx.editMessageReplyMarkup().catch(() => {});
      onEvent({
        id: `telegram:callback:${ctx.callbackQuery.id}`,
        kind: "approval",
        channel: this.channel,
        sender: { id: String(ctx.from.id), trust },
        conversationId: String(ctx.chat?.id ?? ctx.from.id),
        approval,
        at: new Date().toISOString(),
      });
    });
    bot.catch((err) => this.log(`telegram update ${err.ctx.update.update_id} failed: ${err.error instanceof Error ? err.error.message : String(err.error)}`));

    return new Promise((resolve, reject) => {
      bot.start({ onStart: () => resolve() }).catch(reject);
    });
  }

  async send(conversationId: string, msg: OutboundMessage): Promise<void> {
    const parts = splitText(msg.text, MAX_LENGTH);
    for (const [i, part] of parts.entries()) {
      const last = i === parts.length - 1;
      const keyboard = last && msg.buttons?.length ? keyboardOf(msg) : undefined;
      await this.bot.api.sendMessage(conversationId, part, keyboard ? { reply_markup: keyboard } : undefined);
    }
  }

  async stop(): Promise<void> {
    await this.bot.stop();
  }
}

function keyboardOf(msg: OutboundMessage): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const b of msg.buttons ?? []) kb.text(b.label, b.data);
  return kb;
}
