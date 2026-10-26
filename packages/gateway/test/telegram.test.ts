import { describe, expect, test } from "bun:test";
import { telegramTrust, textEvent, type TelegramText } from "../src";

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

  test("group chats are ignored, also for the owner", () => {
    expect(textEvent(msg({ chatId: -5, chatType: "group" }), OWNER)).toBeUndefined();
  });

  test("allowed sender gets allowed-sender trust", () => {
    expect(textEvent(msg({ fromId: FRIEND, chatId: FRIEND }), OWNER, [FRIEND])!.sender.trust).toBe("allowed-sender");
  });
});
