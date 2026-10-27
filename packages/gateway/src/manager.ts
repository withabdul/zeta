import { MEDIA_HINT, type Session, type TurnResult, type UserInput } from "@zeta/core";
import type { Approvals } from "./approvals";
import type { Questions } from "./questions";
import type { SessionStore } from "./store";
import { sessionKey, type ChannelAdapter, type InboundEvent } from "./types";

// Maps events to sessions and runs one turn at a time per session (06).

export interface ManagerOptions {
  adapters: ChannelAdapter[];
  store: SessionStore;
  approvals: Approvals;
  /** Yes/no questions to senders. Undefined = answers are ignored. */
  questions?: Questions;
  /** A new session for the first message of a chat. */
  newSession: (e: InboundEvent) => Session;
  /** Current owner preferences for a session that loads from the store. */
  prefs?: () => Map<string, string>;
  /** Runs one turn with the engine for the session's trust level. */
  runTurn: (s: Session, input: UserInput, signal: AbortSignal) => Promise<TurnResult>;
  /** Before the turn of a message, in queue order (media: keep, convert or remove). Undefined = the input as it is. */
  prepare?: (e: InboundEvent, s: Session, input: UserInput) => Promise<UserInput>;
  /** After a turn that is done (memory writer). */
  afterTurn?: (s: Session, ownerText: string, r: TurnResult) => void;
  /** More commands, for the owner only. */
  commands?: Command[];
  /** Compacts the history of a session (/compact, idle time). Returns the reply. Undefined = no /compact. */
  compact?: (s: Session, why: "owner" | "idle") => Promise<string>;
  /** True when a session waited long enough for an idle compaction. */
  idleDue?: (s: Session) => boolean;
  /** More /status lines (context size). */
  status?: (s: Session) => string[];
  /** The engine of the session sends old images again with each message (MEDIA_HINT). Undefined = true. */
  keepsMedia?: (s: Session) => boolean;
  /** Time between "typing" actions. Test seam. */
  typingMs?: number;
  /** Time between idle checks. Test seam. */
  idleCheckMs?: number;
  log?: (line: string) => void;
}

const TYPING_MS = 4_000;
const IDLE_CHECK_MS = 10 * 60_000;

export interface Command {
  /** With the slash: "/jobs". */
  name: string;
  /** One line for the help text. */
  help: string;
  /** args: the text after the name. Returns the reply. */
  run(e: InboundEvent, args: string): string | Promise<string>;
  /** After the reply went (example: /restart stops the daemon only after its reply). */
  afterReply?(e: InboundEvent): void;
}

interface Queued {
  e: InboundEvent;
  input: UserInput;
}

interface Live {
  session: Session;
  queue: Queued[];
  /** Set while a turn runs. */
  turn?: AbortController;
}

const BASE_HELP = [
  "/stop: stop the current turn and clear the queue",
  "/new: start a new session",
  "/status: show the session state",
];

const COMPACT_HELP = "/compact: put the old messages of the session into a summary";

export const HELP = ["Commands:", ...BASE_HELP].join("\n");

export class SessionManager {
  private readonly live = new Map<string, Live>();
  private readonly adapters: Map<string, ChannelAdapter>;
  private readonly log: (line: string) => void;
  private idleTimer?: ReturnType<typeof setInterval>;

  constructor(private readonly o: ManagerOptions) {
    this.adapters = new Map(o.adapters.map((a) => [a.channel, a]));
    this.log = o.log ?? (() => {});
  }

  /** Starts the idle checks (when compact and idleDue are set). stopAll stops them. */
  startIdleChecks() {
    if (!this.o.compact || !this.o.idleDue || this.idleTimer) return;
    this.idleTimer = setInterval(() => void this.checkIdle(), this.o.idleCheckMs ?? IDLE_CHECK_MS);
  }

  /** Compacts each live session that waits with no turn and is due. No message goes to the chat. */
  async checkIdle() {
    for (const [key, l] of this.live) {
      if (l.turn || l.queue.length || !this.o.idleDue?.(l.session)) continue;
      const line = await this.alone(key, l, (s) => this.o.compact!(s, "idle"));
      this.log(`${key} idle: ${line}`);
    }
  }

  /**
   * Runs work on a session while no turn runs. Messages that come meanwhile wait in the queue and
   * run after it. Returns the text of the work, or the error text.
   */
  private async alone(key: string, l: Live, work: (s: Session) => Promise<string>): Promise<string> {
    l.turn = new AbortController();
    let text: string;
    try {
      text = await work(l.session);
    } catch (err) {
      text = `Compaction failed: ${message(err)}. The history stays.`;
    } finally {
      l.turn = undefined;
    }
    if (this.live.get(key) === l) {
      this.o.store.save(key, l.session);
      if (l.queue.length) void this.drain(l.queue[0]!.e, key, l);
    }
    return text;
  }

  /** Never waits for a turn: a channel that handles updates in order must not block on it. */
  handle = (e: InboundEvent): void => {
    if (e.kind === "approval") return this.approval(e);
    if (e.kind === "answer") return this.answer(e);
    if (e.kind === "command") return void this.command(e).catch((err) => this.log(`command failed: ${message(err)}`));
    if (e.kind !== "message") return;
    const text = e.text?.trim() ?? "";
    if (e.attachments?.length) return this.enqueue(e, { text, media: e.attachments });
    if (text) return this.enqueue(e, { text: e.text! });
  };

  /** Sessions in memory, for the memory writer to refresh preferences. */
  sessions(): Session[] {
    return [...this.live.values()].map((l) => l.session);
  }

  /** Stops all turns (daemon stop). */
  stopAll() {
    clearInterval(this.idleTimer);
    this.idleTimer = undefined;
    for (const l of this.live.values()) {
      l.queue.length = 0;
      l.turn?.abort();
    }
  }

  private approval(e: InboundEvent) {
    // Only the owner approves (05). allowed-sender and agent messages cannot.
    if (e.sender.trust !== "owner" || !e.approval) return;
    const known = this.o.approvals.resolve(e.approval.id, e.approval.ok);
    this.log(`approval ${e.approval.id}: ${known ? (e.approval.ok ? "approved" : "denied") : "unknown or expired"}`);
    if (!known) void this.reply(e, `Approval ${e.approval.id} is closed already.`);
  }

  /** Only the asked sender answers a question (Questions.resolve checks it). */
  private answer(e: InboundEvent) {
    if (!e.answer || !this.o.questions) return;
    const known = this.o.questions.resolve(e.answer.id, e.answer.ok, e.sender.id);
    this.log(`question ${e.answer.id}: ${known ? (e.answer.ok ? "yes" : "no") : "unknown, expired or not for this sender"}`);
  }

  private async command(e: InboundEvent) {
    const text = (e.text ?? "").trim();
    const name = text.split(/\s+/)[0]!.toLowerCase().replace(/@.*$/, "");
    const key = sessionKey(e);
    const l = this.live.get(key);
    if (name === "/stop") {
      const running = Boolean(l?.turn);
      if (l) l.queue.length = 0;
      l?.turn?.abort();
      return this.reply(e, running ? "Stopping the turn." : "No turn runs.");
    }
    if (name === "/new") {
      if (l) {
        l.queue.length = 0;
        l.turn?.abort();
      }
      this.live.delete(key);
      this.o.store.remove(key);
      return this.reply(e, "New session. The next message starts it.");
    }
    if (name === "/status") {
      const s = l?.session ?? this.o.store.load(key);
      if (!s) return this.reply(e, "No session yet.");
      const lines = [
        `Session: ${s.id}`,
        `Mode: ${s.mode}`,
        `Turn: ${l?.turn ? "running" : "idle"}`,
        `Queued: ${l?.queue.length ?? 0}`,
        `Guarded: ${s.guarded ? "yes" : "no"}`,
        `Cost: $${s.engine.costUsd.toFixed(4)}`,
        ...(this.o.status?.(s) ?? []),
      ];
      return this.reply(e, lines.join("\n"));
    }
    if (name === "/compact" && this.o.compact) {
      if (!l) return this.reply(e, "No session in memory: nothing to compact.");
      if (l.turn) return this.reply(e, "A turn runs. Send /compact after it ends.");
      return this.reply(e, await this.alone(key, l, (s) => this.o.compact!(s, "owner")));
    }
    // More commands are for the owner only. Other senders see only the base commands.
    const extra = e.sender.trust === "owner" ? (this.o.commands ?? []) : [];
    const cmd = extra.find((c) => c.name === name);
    if (cmd) {
      await this.reply(e, await cmd.run(e, text.slice(text.split(/\s+/)[0]!.length).trim()));
      return cmd.afterReply?.(e);
    }
    // Telegram sends /start when a chat opens.
    const base = this.o.compact ? [...BASE_HELP, COMPACT_HELP] : BASE_HELP;
    return this.reply(e, ["Commands:", ...base, ...extra.map((c) => `${c.name}: ${c.help}`)].join("\n"));
  }

  private enqueue(e: InboundEvent, input: UserInput) {
    const key = sessionKey(e);
    let l = this.live.get(key);
    if (!l) {
      const session = this.o.store.load(key, this.o.prefs?.()) ?? this.o.newSession(e);
      // Replies, notices and approvals of this session go back to its chat or topic.
      session.origin = key;
      l = { session, queue: [] };
      this.live.set(key, l);
    }
    l.queue.push({ e, input });
    if (!l.turn) void this.drain(e, key, l);
  }

  private async drain(e: InboundEvent, key: string, l: Live) {
    while (l.queue.length) {
      const next = l.queue.shift()!;
      const turn = (l.turn = new AbortController());
      let stopTyping = () => {};
      let sentMedia = false;
      let r: TurnResult;
      try {
        // No "typing" while a question waits for the sender's answer.
        const input = this.o.prepare ? await this.o.prepare(next.e, l.session, next.input) : next.input;
        sentMedia = Boolean(input.media?.length);
        stopTyping = this.typing(e);
        // /stop while the question waited.
        r = turn.signal.aborted ? { status: "stopped", text: "", steps: 0, costUsd: 0 } : await this.o.runTurn(l.session, input, turn.signal);
      } catch (err) {
        r = { status: "error", text: "", steps: 0, costUsd: 0, reason: message(err) };
      } finally {
        stopTyping();
        l.turn = undefined;
      }
      // /new removed the session while the turn ran: do not save it again.
      if (this.live.get(key) === l) this.o.store.save(key, l.session);
      this.log(`${key} turn ${r.status} · ${r.steps} steps · $${r.costUsd.toFixed(4)}`);
      // On an engine that keeps them, images cost tokens on each next message (MEDIA_HINT).
      const keeps = this.o.keepsMedia?.(l.session) ?? true;
      const hint = sentMedia && keeps && r.status !== "stopped" ? `\n\n_${MEDIA_HINT}_` : "";
      await this.reply(e, replyText(r) + hint, true);
      // The memory writer gets the owner's own text, without the media notes.
      if (r.status === "done") this.o.afterTurn?.(l.session, next.input.text, r);
    }
  }

  /** markdown: the text is the model's answer. Command replies are plain text. */
  private async reply(e: InboundEvent, text: string, markdown = false) {
    const adapter = this.adapters.get(e.channel);
    if (!adapter) return this.log(`no adapter for channel ${e.channel}`);
    try {
      await adapter.send(e.conversationId, markdown ? { text, markdown } : { text });
    } catch (err) {
      this.log(`send to ${sessionKey(e)} failed: ${message(err)}`);
    }
  }

  /** "typing" while a turn runs. The status ends after about 5 s, so it is sent again. Returns the stop function. */
  private typing(e: InboundEvent): () => void {
    const adapter = this.adapters.get(e.channel);
    if (!adapter?.typing) return () => {};
    const send = () => void adapter.typing!(e.conversationId).catch(() => {});
    send();
    const timer = setInterval(send, this.o.typingMs ?? TYPING_MS);
    return () => clearInterval(timer);
  }
}

/** The text the owner sees for a turn result. */
export function replyText(r: TurnResult): string {
  if (r.status === "done") return r.text || "(no text)";
  if (r.status === "stopped") return "Stopped.";
  const why = r.reason ? `: ${r.reason}` : "";
  return [r.text, `Turn ended (${r.status}${why}).`].filter(Boolean).join("\n\n");
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
