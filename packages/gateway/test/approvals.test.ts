import { describe, expect, test } from "bun:test";
import type { ApprovalRequest } from "@zeta/core";
import { approvalMessage, Approvals, parseApproval, type OutboundMessage } from "../src";

const req: ApprovalRequest = { sessionId: "s1", tool: "Bash", args: { command: "cat .env" }, reason: "secret file: .env", guarded: false };

function setup(timeoutMs = 1000, fail = false) {
  const sent: OutboundMessage[] = [];
  const approvals = new Approvals(async (m) => {
    if (fail) throw new Error("offline");
    sent.push(m);
  }, timeoutMs);
  const idOf = (m: OutboundMessage) => parseApproval(m.buttons![0]!.data)!.id;
  return { approvals, sent, idOf };
}

describe("Approvals", () => {
  test("the owner's approve resolves true", async () => {
    const { approvals, sent, idOf } = setup();
    const answer = approvals.request(req);
    await Bun.sleep(0);
    expect(approvals.resolve(idOf(sent[0]!), true)).toBe(true);
    expect(await answer).toBe(true);
    expect(approvals.size).toBe(0);
  });

  test("deny resolves false, and a second answer is unknown", async () => {
    const { approvals, sent, idOf } = setup();
    const answer = approvals.request(req);
    await Bun.sleep(0);
    const id = idOf(sent[0]!);
    approvals.resolve(id, false);
    expect(await answer).toBe(false);
    expect(approvals.resolve(id, true)).toBe(false);
  });

  test("timeout denies and tells the owner", async () => {
    const { approvals, sent } = setup(5);
    expect(await approvals.request(req)).toBe(false);
    await Bun.sleep(0);
    expect(sent.at(-1)!.text).toContain("timed out");
  });

  test("the request and its timeout notice get the request, so both go to its origin", async () => {
    const to: (string | undefined)[] = [];
    const approvals = new Approvals(async (_m, r) => void to.push(r.origin), 5);
    expect(await approvals.request({ ...req, origin: "telegram:-100:t3:u1" })).toBe(false);
    await Bun.sleep(0);
    expect(to).toEqual(["telegram:-100:t3:u1", "telegram:-100:t3:u1"]);
  });

  test("a request that cannot be sent is denied", async () => {
    const { approvals } = setup(1000, true);
    expect(await approvals.request(req)).toBe(false);
    expect(approvals.size).toBe(0);
  });

  test("denyAll denies open requests", async () => {
    const { approvals } = setup();
    const answer = approvals.request(req);
    await Bun.sleep(0);
    approvals.denyAll();
    expect(await answer).toBe(false);
  });
});

describe("approvalMessage", () => {
  test("shows tool, reason, guarded note, args and two buttons", () => {
    const m = approvalMessage("ab12", { ...req, guarded: true });
    expect(m.text).toContain("Tool: Bash");
    expect(m.text).toContain("Reason: secret file: .env");
    expect(m.text).toContain("Guarded mode");
    expect(m.text).toContain("cat .env");
    expect(m.buttons!.map((b) => b.data)).toEqual(["approve:ab12", "deny:ab12"]);
  });

  test("long args are cut", () => {
    const m = approvalMessage("ab12", { ...req, args: { command: "x".repeat(5000) } });
    expect(m.text.length).toBeLessThan(2000);
    expect(m.text).toContain("more characters");
  });
});

describe("parseApproval", () => {
  test("reads approve and deny, rejects other data", () => {
    expect(parseApproval("approve:ab12")).toEqual({ id: "ab12", ok: true });
    expect(parseApproval("deny:ab12")).toEqual({ id: "ab12", ok: false });
    expect(parseApproval("other:ab12")).toBeUndefined();
    expect(parseApproval("approve:")).toBeUndefined();
  });
});
