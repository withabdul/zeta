import { describe, expect, test } from "bun:test";
import { FakeCompleter } from "@zeta/core";
import { ROUTER_PROMPT, routeRecords, routerPrompt, type HeartbeatRecord } from "../src";

const records: HeartbeatRecord[] = [
  { source: "memory", type: "memory_suggestion", line: "a" },
  { source: "memory", type: "memory_suggestion", line: "b" },
];

describe("routeRecords", () => {
  test("one call; each record gets its route", async () => {
    const c = new FakeCompleter([{ items: [{ index: 0, route: "act", priority: "normal" }, { index: 1, route: "ignore", priority: "low" }] }]);
    const r = await routeRecords(c, records, { model: "small" });
    expect(r.routed.map((x) => [x.record.line, x.route, x.priority])).toEqual([
      ["a", "act", "normal"],
      ["b", "ignore", "low"],
    ]);
    expect(c.requests).toHaveLength(1);
    expect(c.requests[0]).toMatchObject({ model: "small", system: ROUTER_PROMPT, prompt: routerPrompt(records) });
  });

  test("a record without an answer goes to the digest", async () => {
    const c = new FakeCompleter([{ items: [{ index: 1, route: "log", priority: "low" }] }]);
    const r = await routeRecords(c, records);
    expect(r.routed.map((x) => [x.route, x.priority])).toEqual([
      ["notify", "low"],
      ["log", "low"],
    ]);
  });

  test("bad output throws", async () => {
    const c = new FakeCompleter([{ items: [{ index: 0, route: "shout", priority: "low" }] }]);
    await expect(routeRecords(c, records)).rejects.toThrow("router: bad output");
  });

  test("the prompt numbers the records with source and type", () => {
    expect(routerPrompt(records)).toBe("<records>\n0. [memory/memory_suggestion] a\n1. [memory/memory_suggestion] b\n</records>");
  });
});
