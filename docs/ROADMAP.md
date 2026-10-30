# Zeta Roadmap

Status date: 2026-10-30. Design: [architectures/](architectures/README.md).

## Done

- Architecture docs 00–09 and owner decisions D1–D11.
- `packages/core`: engine interface, Zeta loop, provider interface, tool registry, policy engine, output windowing, loop guard, budget.
- `packages/claude-agent`: `AgentSdkEngine` with the Zeta system prompt, policy and tools.
- `packages/tools`: Glob tool that reads `.gitignore` outside git repositories.
- `packages/memory`: steps 1 and 2 of item 6 below.
- `apps/cli`: REPL, `/model`, `/effort`, `@file` hints, markdown render, transcript (Ctrl+O), steer and queue while the agent works, global `zeta` command.
- `zeta daemon` (Telegram daemon), `zeta setup [--full | --minimal | <section>...]` (sections: provider, model, roles, memory, steer, gateway, scheduler) and a first-launch offer: provider and key, default model, memory writer; Full adds model roles, steer, Telegram and the scheduler. Alt+Backspace and Ctrl+Backspace delete a word in the input.
- Photos and videos (owner decision 2026-10-27, Telegram and CLI; details in 02 "Media input" and 06 "Photos, videos and documents"):
  - Provider-neutral input: `UserInput` (text + `Media`), `Engine.accepts`, `prepareInput` in core. `AgentSdkEngine` sends images as base64 blocks in streaming input.
  - Telegram: photos, videos, video notes, captions, albums; owner and allowed senders. Max 20 MB per file (Bot API). Files in `~/.zeta/media/<date>/`, removed after 7 days.
  - Video: the model cannot read it, so Zeta asks the sender first (buttons in Telegram, `[y/N]` in the CLI). Only after yes: up to 8 frames with ffmpeg (`@zeta/runner`). No audio.
  - CLI: `@photo.png` / `@clip.mp4` attach media after the policy check.
  - The reply after a turn with images says to send `/new`: the engine session keeps the images, and they cost tokens with each next message.
  - The `vision` role is removed.
- Multiline input in the REPL and in the live input while the agent works: Ctrl+J, Alt+Enter and Shift+Enter (CSI u) add a new line; a bracketed paste keeps its new lines; Up and Down move between lines, then through the history.
- Alibaba Model Studio provider (owner decision 2026-10-27; README "Providers"):
  - Token Plan only, Singapore, OpenAI-compatible API, key `ALIBABA_API_KEY` or `keys.json` "alibaba". Fixed model list (the endpoint has no model list for these keys). Default `qwen3.8-max`.
  - Runs on the Zeta engine, not on Claude Code: `packages/openai` (`OpenAiProvider`: tool calls, images as data URLs, `reasoning_content` sent back, JSON answers for `complete`). `ZetaEngine` has the core prompt (now in `@zeta/core`), the `<context>` block, steer, progress events, `/stop` and `complete`.
  - Zeta's own tools for this engine (`packages/tools`): `Read`, `Write`, `Edit`, `Grep`, `Bash`, `WebFetch`, `read_output`. Shell runner in `packages/runner` (clean environment, time limit, output limit).
  - CLI: provider choice in `zeta setup provider` and `/model`; a provider change starts a new session. Daemon: owner, guest, scheduled turns, memory writer and heartbeat router use the engine of the saved provider.
  - Owner decision: Alibaba is used for all work, also scheduled and background calls, although Token Plan allows only interactive use.
  - Effort levels (2026-10-28): `reasoning_effort` per model, only the documented levels (Qwen3.8, DeepSeek V4, GLM-5). `ZetaEngine` sends no level that the model does not take.
- Netra provider (owner decision 2026-10-30; README "Providers"):
  - OpenAI-compatible API at `https://api.netra.sh/v1`, key `NETRA_API_KEY` or `keys.json` "netra". Default `deepseek/deepseek-v4.1-flash`.
  - Model list, context windows, image support and prices from `GET /v1/models` (`NetraModels` in `packages/openai`). Effort levels per model in code (the list does not give them).
  - Cost per call from the list prices. Effort as `reasoning: { effort }`. `reasoning_details` kept in history (`Message.reasoningDetails`) and sent back unchanged.
  - CLI and daemon: one Zeta engine (daemon: one owner/guest pair) per OpenAI-compatible provider.
  - Manual test 2026-10-30: key check, model list, one chat call with effort `low` (reasoning details back, cost $0.0001875).
- Step limit per turn (owner decision 2026-10-30; README "Steps per turn"):
  - 100 steps in all modes (was 12 for chat and assistant, 40 for coding and background), for the Zeta engine and the Agent SDK (`maxTurns`).
  - One global value: config.json `"limits": { "maxSteps": n }`, read at each turn. A value that is not a whole number of 1 or more uses 100.
  - The cost and time limits stay as they were (owner decision). `settings_set` cannot change the step limit: only the file can.
- Session history of the Zeta engine (owner decision 2026-10-28; README "Session history", 03 "Implementation status"):
  - History stays in memory only: no resume after a daemon restart (owner decision).
  - Token use of the last request (input and cached) in `Session.context`; `/status` and the CLI turn line show it. Implicit cache only: no `cache_control` markers.
  - Context window per model: `contextWindows` in config.json, else models.dev (`@zeta/config`, moved from the CLI), else 128K.
  - Old media become text after 3 turns. Above half the limit: stubs for old long tool outputs (with a `read_output` handle) and no old reasoning.
  - Compaction into a summary (smol model; the default model when the smol window is smaller) at `session.compactPercent` (70) of the window, after `session.idleHours` (6) without a message, and with `/compact`. The daemon checks idle sessions every 10 minutes. `settings_set` changes both limits.
  - The `/new` hint after images shows only for the Agent SDK engine (`Engine.keepsMedia`).
- Documents in Telegram and the CLI (owner decision 2026-10-28; details in 02 "Media input" and 06 "Photos, videos and documents"):
  - `Media.kind` `document`; `MediaSupport.pdf`. Telegram `message:document`; a photo or video sent as a file keeps its kind. CLI `@report.pdf`.
  - PDF: native + text. The Agent SDK engine gets a PDF of up to 100 pages as a `document` block; the Zeta engine and longer PDFs get the text (`pdfText`, unpdf in `@zeta/runner`). A scan or another binary format: a note.
  - Text and code files go into the text. Cut at 500 lines / 100k characters; the note names the file with the full text for `Read`. Shared helpers `cutText` and `isBinary` in core (also for CLI `@file`).
  - Documents of allowed senders: `<untrusted>` blocks, text only, and the session enters guarded mode (`prepareTurn` in the daemon). Owner documents are owner content.
- Skills loader, item 4 step 2 (owner decision 2026-10-30; README "Skills", 07 "Implementation status"):
  - `packages/skills`: skill folders with a `SKILL.md` (front matter `name`, `description`) in `~/.zeta/skills` and `<cwd>/.zeta/skills`. A project skill hides a global skill with the same name.
  - Index (name + description, cut at 250 characters) after the core prompt. Read at the first turn and kept in `Session.skills` for the session. Engine option `skills` in `ZetaEngine` and `AgentSdkEngine`.
  - Tool `load_skill(name)` for both engines (not the native skills of the Agent SDK): body, folder path and file list. Owner sessions only; allowed senders get no skills.
  - All skills have owner trust for now (owner decision), also project skills. CLI: `/skills` and `zeta skills`, and the start screen names the project skills.
  - `zeta skills sync [name...] [--all] [--from <dir>]` (owner decision 2026-10-30): copies skills from `~/.agents/skills` into `~/.zeta/skills`. Checklist for a cherry-pick, or names. Copy, not link. `.sync.json` keeps a hash of each copy: source changed = update; copy changed by the owner = ask before overwrite (no terminal: keep); a folder not made by a sync is never changed; a skill removed from the source keeps its copy (a note).

## Next

Items that need paid API usage are marked **($)**.

Priority now (owner decision 2026-10-27). These go before the other open steps; the items below keep their full lists:

1. ~~Files and images~~: photos, videos and documents are done (see Done).
2. ~~Multiline input in the REPL~~: done (see Done).
3. Then the other open steps, in the order of the items below.

### 1. Gateway and Telegram — `packages/gateway`, `packages/scheduler`, `apps/daemon` (06, D10)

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
- ~~Idle session compaction~~: done (see Done). Zeta-engine history in SQLite: not planned (owner decision 2026-10-28: no resume after a restart).
- ~~Documents in Telegram and the CLI~~: done (see Done). Open: Office files (`.docx`, `.xlsx`), and text of scanned PDFs (OCR).
- Voice messages and the audio of videos (needs speech-to-text).
- Video for engines whose model reads video (`accepts.video`): send the file, no frames.
- Files larger than 20 MB: a local Bot API server (up to 2 GB). The owner runs `telegram-bot-api` with an `api_id` / `api_hash`; Zeta gets a config value for its URL.
- Stream the reply while the model writes it (`sendRichMessageDraft`, private chats only). Needs partial text from the engine.
- CLI as a client of the daemon.
- Session management: done for the Zeta engine (see Done). Open: explicit cache markers (`cache_control`) for Alibaba models that support them, after the owner measures the cached percent; per-model `context_strategy: reset` (03).

### 2. CLI and tools polish — `apps/cli`, `packages/tools`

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

### 3. Second engine — Zeta loop over the Messages API (02, D11) **($)**

The Zeta engine runs now with Alibaba (see Done). Open:
- Provider adapter for the Anthropic Messages API (with prompt cache breakpoints).
- Web search tool for the Zeta engine. Owner decision 2026-10-27: compare search APIs first (Exa, Tavily, Firecrawl and others: price, free tier, quality, content extraction), then the owner chooses.
- Effort for the Alibaba models without documented `reasoning_effort` levels (Qwen3.7, Qwen3.6, Kimi, MiniMax): check again when Alibaba documents them. Thinking off (`enable_thinking: false`) is not offered yet.
- A manual test of the Alibaba provider with a Token Plan key (none yet).
- Needs a paid API key to test.

### 4. Skills, skill learning and `/journey` — `packages/skills`, `apps/cli` (04, 07)

Owner decision 2026-10-27. Before the eval harness. `/journey` shows what Zeta learned over time (like `/journey` in Hermes). CLI only.

Step 1: `/journey` for memory (no model call):
- Data from `packages/memory`: facts by `valid_from` and `source`, episodes by date.
- Header: counts of facts and episodes. Timeline: one line for each day with new items, the busiest day, and today.
- List of items: subject or episode title, kind, date.
- Stats: totals, busiest day.

Step 2 (done, see Done): skills loader (07). Open:
- Third-party skills are `untrusted` (05): an install command (`/skills install`) that shows the files and scripts and marks the skill. Their scripts run only with owner approval for each run.
- `/skills` in Telegram.

Step 3: skill learning (07):
- After a successful task with many steps, the memory writer (smol model) makes a draft `SKILL.md` from the session history. No turn traces yet (item 7).
- Drafts are not in the index. The owner approves or rejects them (`/skills review`). Drafts from guarded mode are marked.
- No no-regression gate yet: it needs the eval harness (08).

Step 4: `/journey` with skills:
- Skills by date and category, with status (draft, approved, rejected).
- Links between skills and memory items (a skill draft keeps the facts and episodes of its session).

### 5. Subagents and agent lineage — `packages/agents` (07, 09)

Owner decision 2026-10-27. After skills, before the eval harness. This item gives success criteria 2–4 of 00: Zeta orchestrates, creates agents, and runs agents alone or under a parent.

Step 0: check (no code):
- Check with Context7 how the Claude Agent SDK runs a session: one OS process per session or not. 09 needs all persistent agents in the one daemon (idle RAM < 500 MB). If each agent needs its own process, record the RAM cost and ask the owner before step 3.
- Check if the Agent SDK has its own subagents that Zeta can use, and how they fit the policy engine.

Step 1: ephemeral subagents (07):
- Tool `spawn_subagent(role, task, returnSchema?, budget?)`. Roles: explorer, researcher, reader, planner. Each role has a fixed tool set.
- The child gets the system core, the role prompt and the task only: no persona, no profile, no parent history.
- Result max 400 tokens or `returnSchema`. Depth 2, max 4 concurrent children.
- The child inherits guarded mode. A child that reads untrusted content puts the parent in guarded mode.

Step 2: work that waits for subagents:
- Memory deep read tier (item 6).
- Background tasks and `/tasks` (item 1).
- Roles editor and evaluator (07), each with an on/off flag (principle 9).

Step 3: persistent agents (09):
- `agents` table in SQLite and `~/.zeta/agents/<name>/` (`agent.yaml`, `SOUL.md`, `skills/`, `tasks/`).
- Tool `create_agent` (mothers only). Code checks: caps ⊆ creator caps, budget carved from the creator, depth ≤ 10 (D7), live agents ≤ 10 (D3). No approval; the owner gets a notice (D4).
- Memory namespace per agent. Owner profile read-only for all agents (D5). `share_facts`.
- Owner commands: `/agents`, `/agent <name>`, `/agent pause | retire | caps | budget`.

Step 4: permissions and messages (09):
- `request_permission`: code check first, then the parent decides; guarded mode or a missing cap goes to the owner. Scope and expiry (default 7 days, or lifetime, D6). Revoke cascades.
- Mailbox in SQLite: `InboundEvent` with `kind: "agent_message"`, trust label `agent:<id>`. Guarded mode passes with messages.
- Independent mode: own schedule and own Telegram topic with the owner.

### 6. Memory — `packages/memory` (04)

Owner decision 2026-10-28: the open memory steps go after subagents (item 5). The deep read tier needs subagents.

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

### 7. Eval harness — `packages/evals` (08) **($)**

Last item. Reason: no funding yet for eval runs. One experiment can need 180 runs (30 tasks × 3 runs × 2 variants).

- Turn traces.
- Minimal first version: `coding-small` with about 10 tasks, one experiment (windowing head vs head + tail).
- Then: other suites, baseline for OpenClaw and Hermes, model per role (D9).
- Check the 4 papers from S2 that are not checked yet.

### 8. MCP client — `packages/mcp` (02, 05)

*Written by Zeta, 2026-10-30. This is a proposal. It is not an owner decision. The owner asked to record it and did not choose it yet.*

Position: after the eval harness (item 7). Reason: an MCP server changes the tool list, and eval item 08-2 (stable tool list with masking vs dynamic tool list) must give the data first.

Constraints from 02 and 05:

- Discovery once, at the start of a session. Then the registry is frozen. No tool appears in the middle of a session.
- Each MCP tool becomes a `ToolSpec` with conservative values: `risk: external`, `untrustedOutput: true`, owner sessions only.
- Opt-in for each server in `~/.zeta/config.json`, with a list of allowed tool names. Never all tools of a server.
- Prefix budget: if the tool definitions go above the limit, the server is not loaded, and the owner gets a note. No silent cut.
- One generic tool `mcp_call(server, tool, args)` is the low-token option for a large server. Trade-off: no schema-driven argument parse, so the policy check is weaker.

Open questions:

- Measure the token cost of the current tool definitions first, as the baseline (CLI: 14 tools).
- Check if MCP (calendar, email) gives more value than one native tool for each integration. Item 1 needs these as heartbeat sources.
