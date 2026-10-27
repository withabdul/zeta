import type { ApprovalRequest } from "@zeta/core";
import type { OutboundMessage } from "./types";

// Approval requests to the owner (05). Each has a short ID and a timeout; timeout = deny.

export const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const ARGS_MAX_CHARS = 1500;

interface Pending {
  resolve: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Approvals {
  private readonly pending = new Map<string, Pending>();

  constructor(
    /** Sends to the owner. req tells where: req.origin is the chat or topic of the session. */
    private readonly send: (msg: OutboundMessage, req: ApprovalRequest) => Promise<void>,
    private readonly timeoutMs = APPROVAL_TIMEOUT_MS,
  ) {}

  /** Asks the owner. Resolves false on deny, on timeout, or when the request cannot be sent. */
  request = async (req: ApprovalRequest): Promise<boolean> => {
    const id = crypto.randomUUID().slice(0, 8);
    const answer = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(false);
        void this.send({ text: `Approval ${id} timed out: denied.` }, req).catch(() => {});
      }, this.timeoutMs);
      this.pending.set(id, { resolve, timer });
    });
    try {
      await this.send(approvalMessage(id, req), req);
    } catch {
      this.settle(id, false);
    }
    return answer;
  };

  /** The owner's answer. False when the ID is unknown (already answered or timed out). */
  resolve(id: string, ok: boolean): boolean {
    return this.settle(id, ok);
  }

  /** Denies all open requests (daemon stop). */
  denyAll() {
    for (const id of [...this.pending.keys()]) this.settle(id, false);
  }

  get size() {
    return this.pending.size;
  }

  private settle(id: string, ok: boolean): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve(ok);
    return true;
  }
}

export function approvalMessage(id: string, req: ApprovalRequest): OutboundMessage {
  let args = JSON.stringify(req.args, null, 2) ?? "";
  if (args.length > ARGS_MAX_CHARS) args = `${args.slice(0, ARGS_MAX_CHARS)}\n… (${args.length - ARGS_MAX_CHARS} more characters)`;
  const lines = [
    `Approval ${id}`,
    `Tool: ${req.tool}`,
    `Reason: ${req.reason}`,
    ...(req.guarded ? ["Guarded mode: untrusted content came before this action."] : []),
    `Session: ${req.sessionId}`,
    "",
    args,
  ];
  return {
    text: lines.join("\n"),
    buttons: [
      { label: "Approve", data: `approve:${id}` },
      { label: "Deny", data: `deny:${id}` },
    ],
  };
}

/** Parses button data from approvalMessage. */
export function parseApproval(data: string): { id: string; ok: boolean } | undefined {
  const m = /^(approve|deny):([\w-]+)$/.exec(data);
  return m ? { id: m[2]!, ok: m[1] === "approve" } : undefined;
}
