import { describe, expect, test } from "bun:test";
import type { InboundEvent } from "@zeta/gateway";
import { Daemon, newSession } from "../src/daemon";

const event = (trust: InboundEvent["sender"]["trust"]): InboundEvent => ({
  id: "1",
  kind: "message",
  channel: "telegram",
  sender: { id: "1", trust },
  conversationId: "1",
  text: "hi",
  at: new Date().toISOString(),
});

describe("newSession", () => {
  const prefs = new Map([["pref.reply_language", "id"]]);

  test("the owner gets assistant mode and the owner's preferences", () => {
    const s = newSession(event("owner"), "/work", prefs);
    expect(s.mode).toBe("assistant");
    expect(s.trust).toBe("owner");
    expect(s.prefs.get("pref.reply_language")).toBe("id");
  });

  test("an allowed sender gets chat mode and no owner preferences", () => {
    const s = newSession(event("allowed-sender"), "/work", prefs);
    expect(s.mode).toBe("chat");
    expect(s.trust).toBe("allowed-sender");
    expect(s.prefs.size).toBe(0);
  });
});

describe("Daemon", () => {
  const log = () => {};
  const paths = { memoryPath: ":memory:", gatewayPath: ":memory:" };

  test("needs the Telegram owner", () => {
    expect(() => new Daemon({ config: {}, keys: { telegram: "t" }, log, ...paths })).toThrow("no Telegram owner");
  });

  test("needs the bot token", () => {
    expect(() => new Daemon({ config: { telegram: { owner: 1 } }, keys: {}, log, ...paths })).toThrow("no Telegram bot token");
  });
});
