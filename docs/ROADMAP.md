# Zeta Roadmap

Status date: 2026-10-27. Design: [architectures/](architectures/README.md).

## Done

- Architecture docs 00–09 and owner decisions D1–D11.
- `packages/core`: engine interface, Zeta loop, provider interface, tool registry, policy engine, output windowing, loop guard, budget.
- `packages/claude-agent`: `AgentSdkEngine` with the Zeta system prompt, policy and tools.
- `packages/tools`: Glob tool that reads `.gitignore` outside git repositories.
- `packages/memory`: steps 1 and 2 of item 1 below.
- `apps/cli`: REPL, `/model`, `/effort`, `@file` hints, markdown render, transcript (Ctrl+O), steer and queue while the agent works, global `zeta` command.
- `zeta daemon` (Telegram daemon), `zeta setup [--full | --minimal | <section>...]` (sections: provider, model, roles, memory, steer, gateway, scheduler) and a first-launch offer: provider and key, default model, memory writer; Full adds model roles, steer, Telegram and the scheduler. Alt+Backspace and Ctrl+Backspace delete a word in the input.
- Photos and videos (owner decision 2026-10-27, Telegram and CLI; details in 02 "Media input" and 06 "Photos and videos"):
  - Provider-neutral input: `UserInput` (text + `Media`), `Engine.accepts`, `prepareInput` in core. `AgentSdkEngine` sends images as base64 blocks in streaming input.
  - Telegram: photos, videos, video notes, captions, albums; owner and allowed senders. Max 20 MB per file (Bot API). Files in `~/.zeta/media/<date>/`, removed after 7 days.
  - Video: the model cannot read it, so Zeta asks the sender first (buttons in Telegram, `[y/N]` in the CLI). Only after yes: up to 8 frames with ffmpeg (`@zeta/runner`). No audio.
  - CLI: `@photo.png` / `@clip.mp4` attach media after the policy check.
  - The reply after a turn with images says to send `/new`: the engine session keeps the images, and they cost tokens with each next message.
  - The `vision` role is removed.
- Multiline input in the REPL and in the live input while the agent works: Ctrl+J, Alt+Enter and Shift+Enter (CSI u) add a new line; a bracketed paste keeps its new lines; Up and Down move between lines, then through the history.

## Next

Items that need paid API usage are marked **($)**.

Priority now (owner decision 2026-10-27). These go before the other open steps; the items below keep their full lists:

1. ~~Files and images~~: photos and videos are done (see Done). Documents are in item 2.
2. ~~Multiline input in the REPL~~: done (see Done).
3. Then the other open steps, in the order of the items below.

### 1. Memory — `packages/memory` (04)

Step 1 (done):
- SQLite store (`bun:sqlite`) at `~/.zeta/memory.db`: `facts` and `episodes` tables, FTS5 index, namespaces.
- One current value per subject, enforced by the unique index (P19).
- Tools: `memory_search`, `memory_write`, `memory_replace`, `memory_invalidate`. Change and forget need owner approval.
- Profile block in the per-turn context. `Session.prefs` filled from owner preferences.
- `/memory` CLI command to list, set, forget and show history.

Step 2 (done):
- Model roles `default`, `smol` (and `vision`, removed later with photo and video input), set in the `/model` picker (`r` changes the role).
- One-shot structured model call (`AgentSdkEngine.complete`).
- Memory writer with the smol model, off by default (`/memory auto on`). Episodes. Suggestions for changed values (`/memory review`, `accept`, `reject`).
- Read path: profile + targeted facts and episodes by words of the owner message.
- Views: `/memory export` and `/memory import` for `USER.md` and `MEMORY.md`.
- Decay of weak inferred facts at CLI start.

Next steps:
- Deep read tier (needs subagents, 07).
- Episode merge into monthly summaries (needs a model call).
- Preference binding in tool defaults (needs tools with preference arguments, from the gateway).

### 2. Gateway and Telegram — `packages/gateway`, `packages/scheduler`, `apps/daemon` (06, D10)

Step 1 (done):
- `packages/config`: `~/.zeta/config.json` and keys, shared by the CLI and the daemon.
- `InboundEvent`, `ChannelAdapter`; session manager with one serial queue per chat, `/stop`, `/new`, `/status`.
- Sessions in SQLite (`~/.zeta/gateway.db`): mode, trust, guarded mode, Agent SDK session ID to resume.
- Telegram adapter (grammY): private chats only, sender allowlist (D2), unknown senders get no reply.
- Owner approvals in Telegram with buttons; timeout 5 minutes = deny. Only the owner can approve.
- Allowed senders: chat mode, no owner memory, no file or shell tools; policy denies external and destructive tools for them.
- `Engine.runTurn` takes an abort signal (`/stop`). Turn status `stopped`.

Step 2 (done):
- Scheduler (`packages/scheduler`): jobs in SQLite (`~/.zeta/scheduler.db`), own 5-field cron parser, follow-ups.
- Owner time zone: `timezone` (IANA) in `~/.zeta/config.json`, default the system zone. Cron, quiet hours, `at` times of follow-ups, job lists, and the date in `<context>` (daemon and CLI) use it. Summer time: a time that comes two times runs once; a time that the clock skips runs after the gap. A due job is claimed before it runs; runs that the daemon missed become one run.
- Tools `schedule_task`, `list_scheduled`, `cancel_scheduled` (owner sessions only). No approval (same rule as D4); a job made in guarded mode runs in guarded mode. Max 50 jobs.
- Each job runs as a turn in a background session (`job:<id>`); a cron job keeps its session between runs.
- Heartbeat: code checks the sources; no records = no model call. Records go to one router call (smol model): ignore, log, notify, act. Router error = all records to the digest. First source: memory suggestions that wait for review.
- Interrupt policy: quiet hours (default 22:00 to 07:00), max 4 messages per hour, digest after 60 minutes, urgent goes always. Each notice states its reason and event type. `/mute <type>` stores `pref.notify_off.<type>` in memory; `/unmute` removes it. Follow-ups (type `followup`) cannot be muted (owner decision 2026-10-27): all follow-ups share one type, so a mute would stop later reminders too. Their notices have no mute line, and an old mute has no effect.
- Owner commands in the session manager: `/jobs`, `/jobs rm <id>`, `/mute`, `/unmute`.
- A change of `~/.zeta/config.json` by a tool needs owner approval (D4 exception). The daemon watches the file: `timezone`, `scheduler`, `memoryAuto`, models and efforts apply at once; `telegram` needs a restart; a bad file changes nothing. The owner gets a message for each change.
- Tools `settings_get` / `settings_set` (`@zeta/tools`): the owner's time zone and the memory writer, values checked in code, never `telegram`. The tool names config.json in `paths`, so the approval rule applies. The CLI watches config.json too (time zone and memory writer only). The shared watcher is in `@zeta/config`.
- `<context>` has `sender: owner | allowed-sender`; the core prompt says to address the owner as "you".
- Telegram topics (owner decision 2026-10-27): forum groups and private chats with topics. One session per topic (conversation ID `<chat>[:t<topic>][:u<sender>]`; a private chat with no topic keeps its old ID). `Session.origin` is the session key: replies, job notices (`jobs.origin`, scheduler schema 2) and approvals go back to the topic. A digest and approvals of allowed senders go to the owner's private chat.
- Telegram UX (2026-10-27): "typing" while a turn runs (sent again every 4 s). Model replies and notices go as rich messages (`sendRichMessage`, Markdown parsed by Telegram, max 32768 characters); a rejected rich message goes again as plain text. An image `![](url)` becomes a link, so injected text cannot make Telegram get a URL with private data (05). Approvals and command replies stay plain text.
- Telegram groups (owner decision 2026-10-27): only groups in `telegram.groups`. Zeta answers a mention, a reply to the bot, or a command for it. Session per topic and per sender. The owner has full rights in a listed group.

Step 3 (done, owner decision 2026-10-27):
- `zeta service install | uninstall | status | logs` (Linux): a systemd system service at `/etc/systemd/system/zeta.service`, `User=` the owner, absolute paths of bun and the CLI entry, `Restart=always`, starts at boot after the network. Install refuses root and a daemon that cannot start.
- Windows (owner decision 2026-10-27, laptop, start at login is enough): `zeta service` writes the per-user Run key (no admin) with `conhost --headless … zeta daemon --supervise`, and starts it now. `zeta daemon --supervise` (any system) starts the daemon again after an exit (1 s after code 0, 10 s after a crash), writes `~/.zeta/logs/daemon.log` (moved to `.1` above 5 MB) and `~/.zeta/daemon.pid`. `status` and `uninstall` find the supervisor by the PID file; `taskkill /T /F` stops it with the daemon.
- `/restart` (owner only, only under a supervisor: systemd, found by `INVOCATION_ID`, or `--supervise`, found by `ZETA_SUPERVISED`): the reply goes first, then the daemon stops and systemd starts it again. A note in `~/.zeta/restart.json` makes the new daemon say "Zeta is back" in the chat or topic of the command (only for a note younger than 10 minutes).

Next steps:
- More heartbeat sources and triggers (webhook, file change, calendar, email).
- Background tasks and `/tasks` (needs subagents, 07).
- Idle session compaction. History of the Zeta engine in SQLite (the Agent SDK keeps its own history now).
- Documents in Telegram and the CLI: PDF, text and code files (photos and videos are done).
- Voice messages and the audio of videos (needs speech-to-text).
- Video for engines whose model reads video (`accepts.video`): send the file, no frames.
- Files larger than 20 MB: a local Bot API server (up to 2 GB). The owner runs `telegram-bot-api` with an `api_id` / `api_hash`; Zeta gets a config value for its URL.
- Stream the reply while the model writes it (`sendRichMessageDraft`, private chats only). Needs partial text from the engine.
- CLI as a client of the daemon.
- `packages/runner`: shell runner with a clean environment, timeout and output limit. Needed for item 4, where Zeta runs shell commands itself.

### 3. CLI and tools polish — `apps/cli`, `packages/tools`

- More tools in `packages/tools`.
- Fixes found in daily use.
- Code health: DRY, YAGNI, file size (owner request 2026-10-27). Candidates found on 2026-10-27; check each again before the change. No change in behavior; the tests must stay green.
  - DRY:
    - The error text `e instanceof Error ? e.message : String(e)` is in 31 places in 16 files. One helper in core.
    - `Approvals` and `Questions` (gateway) have the same pending, timeout and settle logic. One base for both.
    - `const ESC = "\x1b["` is in 4 CLI files (`editor`, `prompter`, `model-picker`, `transcript`). Move it to `ui/term.ts`, with the other cursor and screen sequences.
    - The user message with media goes into history the same way in `loop.ts` and in `AgentSdkEngine`. One helper in core.
  - YAGNI: look for options, test seams and exports that nothing uses, and remove them. Example: `InboundEvent.kind` has `heartbeat`, `cron` and `trigger`, but no code makes these events (the scheduler calls the engine directly). `trigger` is in the design of background tasks (06): keep it or add it again with that work.
  - Split large files, each part one job:
    - `packages/gateway/src/telegram.ts` (458 lines): text and group rules, media download and albums, sending, polling.
    - `apps/cli/src/views/model-picker.ts` (588 lines): state and keys (reducer), rendering (cells, lines), terminal open.
    - `apps/cli/src/input/editor.ts` (396 lines): the pure editor reducer, and the terminal part (`readLine`, `liveInput`).
    - `apps/daemon/src/daemon.ts` (402 lines): the `Daemon` class, and the owner commands, heartbeat source and config change helpers.
    - `apps/cli/src/service.ts` (282 lines): systemd (Linux) and the Run key (Windows) in two files.
    - `packages/scheduler/src/scheduler.ts` (328 lines): the notice and digest text functions in their own file.
  - Keep as they are: `packages/memory/src/store.ts` (411 lines) is one SQLite store with one job; a split gives no gain.

### 4. Second engine — Zeta loop over the Messages API (02, D11) **($)**

- Provider adapter for the Messages API.
- Needs a paid API key to test.

### 5. Eval harness — `packages/evals` (08) **($)**

Last item. Reason: no funding yet for eval runs. One experiment can need 180 runs (30 tasks × 3 runs × 2 variants).

- Turn traces.
- Minimal first version: `coding-small` with about 10 tasks, one experiment (windowing head vs head + tail).
- Then: other suites, baseline for OpenClaw and Hermes, model per role (D9).
- Check the 4 papers from S2 that are not checked yet.
