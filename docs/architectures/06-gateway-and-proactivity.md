# 06 — Gateway, Sessions, Proactivity

## Gateway

Each channel has an adapter. The adapter converts channel messages to one type and back.

```ts
interface InboundEvent {
  id: string;
  kind: "message" | "command" | "heartbeat" | "cron" | "trigger" | "approval" | "answer";
  channel: string;             // "cli" | "telegram" | ...
  sender: { id: string; trust: "owner" | "allowed-sender" | "untrusted" };
  conversationId: string;      // channel chat / thread
  text?: string;
  attachments?: Media[];       // images and videos, saved to disk by the adapter (02, Media input)
  answer?: { id: string; ok: boolean };  // kind "answer": the sender's answer to a yes/no question
  at: string;
}

interface ChannelAdapter {
  start(onEvent: (e: InboundEvent) => void): Promise<void>;
  send(conversationId: string, msg: OutboundMessage): Promise<void>;
  capabilities: { markdown: boolean; maxLength: number; buttons: boolean; files: boolean };
}
```

The adapter formats output to the channel limits (split long messages, convert markdown). The agent does not need to know the channel format.

First adapters: CLI and Telegram (owner decision D10).

### Photos, videos and documents (Telegram)

- The adapter takes `photo` (the largest size), `video`, `video_note` and `document`. A document with an image or video MIME type (a photo or video sent as a file) is an image or a video; other documents are `document` (02, Media input). A document file keeps the extension of its name. The caption is the text; in a group, the caption follows the same rules as text (mention, reply, command). A caption that starts with `/` is not a command when the message has a file.
- The sender check comes before the download: files of unknown senders are never downloaded (05).
- Download: `getFile`, then the file URL. The URL has the bot token, so it never goes in a log line or an error. Max 20 MB (Bot API limit): a larger file gets a notice and no turn. A local Bot API server (up to 2 GB) is on the roadmap.
- Files go to `~/.zeta/media/<YYYY-MM-DD>/<chat>-<message>.<ext>`. The daemon removes day folders older than 7 days at start. The engine session keeps its own copy of the images until `/new`.
- An album (same `media_group_id`) becomes one event when no message of it came for 1.5 s.
- Events of one chat go out in message order: a text sent after a photo waits for the photo's download.
- The session manager calls `prepare` (02, Media input) before the turn, without "typing" while a question waits. `/stop` while a question waits stops the turn.
- Documents of allowed senders are untrusted (05): `prepareTurn` in the daemon passes `untrusted` and puts the session in guarded mode.

### Questions to the sender

`Questions` (gateway) asks a yes/no question with buttons (`q:yes:<id>:<sender>`). It is not an approval (05): only the asked sender can answer, also an allowed sender. A press of another user gets "This question is not for you." and does not remove the buttons. No answer in 5 minutes = no. The CLI asks with a `[y/N]` prompt.

## Sessions

- Session key: `channel + conversationId` for chats; `repoPath` for coding sessions; one session per scheduled job.
- Each session has a **serial queue**. One turn at a time. New messages during a turn are queued; the owner can send `/stop` to cancel the current turn.
- Sessions persist to SQLite: history, summary, mode, guarded mode state, frozen prefix version.
- Idle session: after a time limit, compact and close. A new message opens a new session with the summary.

## Foreground and background work

Some tasks take minutes (research, long coding, many web pages). The owner should not wait in chat.

- **Foreground** turn: answers fast. If the task is large, it calls `spawn_subagent(background: true)` and replies "started, I will report back".
- **Background** task: runs as a subagent with its own clean context and budget (07). On finish, it creates an `InboundEvent(kind: "trigger")` for the parent session with the result summary.
- The owner can list and cancel background tasks (`/tasks`).

### Background task state in files

A background task keeps its durable state in files, not only in its context. (S2, S1) A crash, restart, or reset must not lose the work.

```
~/.zeta/tasks/<task-id>/
  task.md        # brief from the parent, contract (07), budget
  status.json    # state: queued | running | waiting_approval | done | failed; step count; cost
  progress.md    # append-only log: what is done, what is next
  handoff.md     # written at reset or stop; the next run starts from this file
  result.md      # final result for the parent
  outputs/       # saved full tool outputs (handles from 03)
```

On daemon start, the scheduler reads all `status.json` files. Tasks in `running` state continue from `handoff.md` or `progress.md`.

Source: P20 uses a Frontend Agent for dialogue and a Backend Agent in a separate context. Mixed execution reached 91.04% task success vs 72.39% for direct tool use, on a 134-case in-car benchmark. The domain is different from ours, so experiment with it in 08.

## Proactivity

Personal assistants are weak at proactivity compared to reactive work. (P15) Zeta makes proactivity a harness feature with clear rules, not a hope that the model will act.

### Event sources

| Source | Example |
| :--- | :--- |
| Heartbeat | Every N minutes, a cheap check: "is there anything due or changed?" |
| Cron | Owner-defined: "every weekday 08:00, send agenda" |
| Triggers | Webhook, file change, calendar change, email arrival |
| Follow-ups | Agent created: "check the deploy in 30 minutes" (`schedule_task`) |

### Heartbeat design

Heartbeat must be cheap. Most heartbeats must end without a model call.

1. Code checks sources first (due tasks, new events since last check). No events → stop. No model call.
2. Events exist → convert to one-line records (03).
3. Router model (cheap) classifies each record: `ignore`, `log`, `notify`, `act`.
4. `notify` / `act` → run a normal turn in a `background` session with the records as input.

### Interrupt policy

The agent may notify the owner only when the policy allows it. Rules in code:

- Quiet hours (from preferences). Outside them: only `urgent`.
- Max notifications per hour.
- Batch low-priority items into one digest.
- Each notification states why it is sent (which event, which rule).
- The owner can reply "not useful" — the system stores this as a preference for that event type.

### Proactivity in a turn

In normal turns, the context assembler can add one short "open loops" block: unfinished tasks and follow-ups related to the current topic (from episodic memory). This helps the agent infer unstated needs (P15) without a large history in context.
