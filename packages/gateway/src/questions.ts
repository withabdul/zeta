import type { OutboundMessage } from "./types";

// Yes/no questions to the sender of a message (example: "extract frames from the video?").
// Not an approval (05): only the asked sender can answer. Timeout = no.

export const QUESTION_TIMEOUT_MS = 5 * 60_000;

export interface Question {
  conversationId: string;
  /** The sender who can answer. */
  senderId: string;
  text: string;
}

interface Pending {
  senderId: string;
  conversationId: string;
  resolve: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Questions {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly send: (conversationId: string, msg: OutboundMessage) => Promise<void>,
    private readonly timeoutMs = QUESTION_TIMEOUT_MS,
  ) {}

  /** Resolves false on no, on timeout, or when the question cannot be sent. */
  request = async (q: Question): Promise<boolean> => {
    const id = crypto.randomUUID().slice(0, 8);
    const answer = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(false);
        void this.send(q.conversationId, { text: "No answer: the answer is no." }).catch(() => {});
      }, this.timeoutMs);
      this.pending.set(id, { senderId: q.senderId, conversationId: q.conversationId, resolve, timer });
    });
    try {
      await this.send(q.conversationId, questionMessage(id, q.text, q.senderId));
    } catch {
      this.settle(id, false);
    }
    return answer;
  };

  /** The answer of senderId. False when the ID is unknown or another sender answers. */
  resolve(id: string, ok: boolean, senderId: string): boolean {
    if (this.pending.get(id)?.senderId !== senderId) return false;
    return this.settle(id, ok);
  }

  /** Answers no to all open questions (daemon stop). */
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

/** The button data has the sender, so a channel can ignore a press of another user (groups). */
export function questionMessage(id: string, text: string, senderId: string): OutboundMessage {
  return {
    text,
    buttons: [
      { label: "Yes", data: `q:yes:${id}:${senderId}` },
      { label: "No", data: `q:no:${id}:${senderId}` },
    ],
  };
}

/** Parses button data from questionMessage. */
export function parseQuestion(data: string): { id: string; ok: boolean; senderId: string } | undefined {
  const m = /^q:(yes|no):([\w-]+):([\w-]+)$/.exec(data);
  return m ? { id: m[2]!, ok: m[1] === "yes", senderId: m[3]! } : undefined;
}
