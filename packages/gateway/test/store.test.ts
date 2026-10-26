import { describe, expect, test } from "bun:test";
import { Session } from "@zeta/core";
import { SessionStore } from "../src";

describe("SessionStore", () => {
  test("saves and loads a session with its engine state", () => {
    const store = new SessionStore(":memory:");
    const s = new Session("s1", "chat", "/work");
    s.trust = "allowed-sender";
    s.guarded = true;
    s.engine = { sessionId: "sdk-1", costUsd: 0.25 };
    store.save("telegram:1", s);

    const prefs = new Map([["lang", "id"]]);
    const back = store.load("telegram:1", prefs)!;
    expect(back.id).toBe("s1");
    expect(back.mode).toBe("chat");
    expect(back.cwd).toBe("/work");
    expect(back.trust).toBe("allowed-sender");
    expect(back.guarded).toBe(true);
    expect(back.engine).toEqual({ sessionId: "sdk-1", costUsd: 0.25 });
    expect(back.prefs.get("lang")).toBe("id");
  });

  test("save updates the row; remove deletes it", () => {
    const store = new SessionStore(":memory:");
    const s = new Session("s1", "assistant", "/work");
    store.save("k", s);
    s.engine = { sessionId: "sdk-2", costUsd: 1 };
    store.save("k", s);
    expect(store.load("k")!.engine.sessionId).toBe("sdk-2");
    store.remove("k");
    expect(store.load("k")).toBeUndefined();
  });
});
