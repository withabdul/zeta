# Zeta

English · [Bahasa Indonesia](README.id.md)

Evidence-based agent harness: personal assistant + coding agent. Runtime: Bun.

Design: [docs/architectures/](docs/architectures/README.md)

## Motivation

Hermes Agent and OpenClaw are good agents. But no agent shows proof that it can do almost the same tasks with fewer tokens.

Zeta is an attempt to get that proof. It does not make new research. It uses evidence from published research, and our own eval tests each claim on real tasks:

- **Task success is the main metric.** A change must not decrease success.
- **Cost per solved task is the constraint.** A design rule stays only when the eval shows that it keeps success and uses fewer tokens.

Full motivation: [docs/architectures/00-motivation.md](docs/architectures/00-motivation.md)

## Layout

| Path | Status | Doc |
| :--- | :--- | :--- |
| `packages/core` | Engine interface, Zeta loop and `ZetaEngine`, provider interface, Zeta system prompt, tool registry, policy engine, output windowing, stubs and compaction of old history. Media input: `UserInput` (text + images, videos and documents), `Engine.accepts`, `prepareInput` | 02, 03, 05, 06 |
| `packages/claude-agent` | `AgentSdkEngine`: Claude Agent SDK loop with Zeta policy and tools | 02 |
| `packages/openai` | `OpenAiProvider`: provider for OpenAI-compatible Chat Completions APIs (tool calls, images, thinking text, JSON for the memory writer). Alibaba Model Studio Token Plan: endpoint, models. Netra: endpoint, model list from the API, prices | 02 |
| `packages/memory` | SQLite store (`~/.zeta/memory.db`): facts with one current value per subject, episodes with FTS5, namespaces. Tools `memory_search`, `memory_write`, `memory_replace`, `memory_invalidate`. Memory block (profile + related facts and episodes) per turn. Memory writer (smol model, off by default), suggestions, `USER.md` / `MEMORY.md` views, decay | 04 |
| `packages/config` | Owner files in `~/.zeta` that the CLI and the daemon share: `config.json`, `secrets/keys.json` | — |
| `packages/gateway` | `InboundEvent` and `ChannelAdapter` types, session manager (one turn at a time per chat, `/stop`, `/new`, `/status`, `/compact`, idle compaction), sessions in SQLite (`~/.zeta/gateway.db`), owner approvals with buttons and a timeout, yes/no questions to the sender, Telegram adapter (grammY, private chats and listed groups, topics, sender allowlist, photos, videos and documents) | 05, 06 |
| `packages/scheduler` | Jobs in SQLite (`~/.zeta/scheduler.db`): cron (5 fields, owner's time zone) and follow-ups. Tools `schedule_task`, `list_scheduled`, `cancel_scheduled`. Heartbeat: code checks the sources, then one router call (smol model) only when there are records. Interrupt policy: quiet hours, max messages per hour, digest, mute per event type | 06 |
| `packages/tools` | Glob tool that reads `.gitignore` also outside git repositories. `settings_get` / `settings_set`: the owner's time zone, the memory writer and the compaction limits in `~/.zeta/config.json` (a change needs approval). Tools of the Zeta engine: `Read`, `Write`, `Edit`, `Grep`, `Bash`, `WebFetch`, `read_output` | 02 |
| `packages/skills` | Skill folders with a `SKILL.md` in `~/.zeta/skills` and `<cwd>/.zeta/skills`. Skills index in the system prompt, frozen for each session. Tool `load_skill` | 07 |
| `packages/runner` | Video frames with ffmpeg (`extractFrames`). PDF text with unpdf (`pdfText`). Shell runner for `Bash`: clean environment (no API keys), time limit, output limit. No sandbox in v1 | 05, 06 |
| `packages/evals` | Placeholder | 08 |
| `apps/cli` | Minimal REPL: `AgentSdkEngine` (Anthropic) or `ZetaEngine` (Alibaba), live hints for `/` commands and `@` files (`@file` attaches content after a policy check; `@photo.png`, `@clip.mp4` and `@report.pdf` attach an image, a video or a PDF), approvals in the terminal, cost per turn, `/memory` to read and change memory, `/skills` to list the skills, model roles (default, smol) in `/model`, `zeta setup` (onboarding, also per section), `zeta daemon` (starts the daemon), Alt+Backspace / Ctrl+Backspace delete a word, multiline input | 02, 04, 05, 06 |
| `apps/daemon` | Telegram daemon: owner chats in assistant mode with memory; allowed senders in chat mode without file, shell or memory tools. Scheduler: jobs run in background sessions, results go to the owner's chat; owner commands `/jobs`, `/mute`, `/unmute`. Starts with `zeta daemon` | 01, 06 |

## Commands

```sh
bun install
bun test
bun run typecheck
bun run zeta -- --mode coding-edit   # REPL; options: --mode, --model, --cwd
bun run zeta setup                   # onboarding, see Setup below
bun run daemon                       # Telegram daemon, see Telegram daemon below
```

### Global `zeta` command

```sh
cd apps/cli && bun link   # once; adds `zeta` to ~/.bun/bin
zeta --mode coding-edit   # from any directory; uses --cwd = current directory
zeta setup                # onboarding
zeta daemon               # Telegram daemon
```

The link points to the source, so changes are live. Remove with `bun unlink` in `apps/cli`.

### Multiline input

Enter sends the message. These keys add a new line:

- Ctrl+J: in all terminals.
- Alt+Enter: in most terminals. Windows Terminal uses Alt+Enter for full screen; use Ctrl+J there.
- Shift+Enter: only when the terminal sends it as `ESC [13;2u`. Most terminals send it as a plain Enter. In Windows Terminal, add this to `actions` in `settings.json`:

  ```json
  { "command": { "action": "sendInput", "input": "\u001b[13;2u" }, "keys": "shift+enter" }
  ```

A paste with new lines stays in the input and sends nothing: the terminal must support bracketed paste (Windows Terminal, most Linux and macOS terminals). Up and Down move between the lines; at the first or the last line, they go through the history. Home, End, Ctrl+A, Ctrl+E and Ctrl+U work on the line of the cursor.

### Skills

A skill is a folder with a `SKILL.md`: front matter with `description` (and an optional `name`), then the instructions. The folder can also have reference files and scripts.

```markdown
---
name: weekly-report
description: Write the weekly report from the notes in ~/notes. Use when the owner asks for the weekly report.
---

1. Read the notes of this week ...
```

- Folders: `~/.zeta/skills/<name>/` (global) and `<cwd>/.zeta/skills/<name>/` (project). A project skill hides a global skill with the same name.
- The name is the front matter `name`, else the folder name: lowercase letters, digits and `-`, at most 64 characters. A folder without `description` is skipped.
- The system prompt has one line for each skill (name and description, cut at 250 characters). The model calls `load_skill(name)` to get the instructions, the folder path and its file list. Scripts run through `Bash` with the normal policy.
- The list is read at the first turn of a session and stays the same for that session (prompt cache). A new or changed skill is in the next session (`/new`). `load_skill` reads the current file.
- `/skills` in the CLI (or `zeta skills`) lists the skills and the folders that were skipped. The start screen names the skills of the project folder.
- All skills have owner trust now: read the skills in a repository of another person before you use Zeta there. Allowed senders in Telegram do not get skills.

Copy skills from another agent folder (default `~/.agents/skills`) into `~/.zeta/skills`:

```sh
zeta skills sync                        # checklist: Space selects, a selects all or none, Enter copies
zeta skills sync find-docs skill-creator   # only these skills, no checklist
zeta skills sync --all                  # all skills
zeta skills sync --from ~/.claude/skills   # another source folder
```

- The sync copies the folders (not links) and keeps a hash of each copy in `~/.zeta/skills/.sync.json`.
- Next sync: a skill whose source changed shows "update" (selected in the checklist). If you changed the copy too, Zeta asks before it replaces the copy; without a terminal it keeps your change. A copy that you changed while the source did not change stays.
- A folder in `~/.zeta/skills` that a sync did not make is never changed. A skill removed from the source keeps its copy; the sync names it.

### Setup

```sh
zeta setup             # asks: Full or Minimal
zeta setup --minimal   # sign-in, default model, memory writer
zeta setup --full      # Minimal + model roles, steer, Telegram, scheduler
zeta setup gateway     # only one section; you can name more: zeta setup provider model
```

Sections: `provider` (sign-in), `model` (default model and effort), `roles` (smol), `memory`, `steer`, `gateway` (Telegram, also `telegram`), `scheduler`. Sections always run in this order. `model` and `roles` need a sign-in; if there is none, run `zeta setup provider` first.

The `provider` section asks which provider to use, then its sign-in.

The first `zeta` run without `~/.zeta/config.json` offers the same setup (you can skip it). Run `zeta setup` again at any time: the saved values are the first choice of each question, and Ctrl+C keeps what you saved before. Setup writes `~/.zeta/config.json` and `~/.zeta/secrets/keys.json`; you can still edit them yourself.

### Providers

| Provider | Engine | Sign-in | Models |
| :--- | :--- | :--- | :--- |
| Anthropic | `AgentSdkEngine` (Claude Agent SDK) | Claude Code login, `ANTHROPIC_API_KEY`, or a stored key | From the Agent SDK |
| Alibaba Model Studio | `ZetaEngine` (Zeta's own loop) | `ALIBABA_API_KEY`, or a stored key | Fixed Token Plan list: Qwen3.8 Max (default), Qwen3.8 Flash, Qwen3.7, DeepSeek V4, GLM-5, and others |
| Netra | `ZetaEngine` (Zeta's own loop) | `NETRA_API_KEY`, or a stored key | From the Netra API (`/v1/models`). Now: DeepSeek V4.1 Flash (default) |

Alibaba Model Studio:

- Only **Token Plan** (Personal or Team), international. Token Plan has one region, Singapore: `https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1` (OpenAI-compatible API).
- Get the key in the Model Studio console: Token Plan → My Subscription. A Token Plan key starts with `sk-sp-`. A pay-as-you-go key or a Coding Plan key does not work on this endpoint.
- Alibaba allows Token Plan only for interactive use in coding and agent tools. Scheduled jobs, the heartbeat and the memory writer are calls without the owner. If you use Alibaba for them, that is your decision.
- The Zeta engine uses Zeta's own tools: `Read`, `Write`, `Edit`, `Grep`, `Glob`, `Bash` (PowerShell on Windows, bash elsewhere, without Zeta's API keys), `WebFetch` and `read_output`. There is no web search yet.
- Images: only Qwen3.8 Max, Qwen3.8 Flash and Qwen3.7 Plus read them. Other models get a text note.
- Effort (`/effort`, `/model`): sent as `reasoning_effort`, only with the levels that the model takes: Qwen3.8 Max and Flash `low`, `medium`, `xhigh` (default `xhigh`); DeepSeek V4 Pro and GLM-5.2 `high`, `max`; DeepSeek V4.1 Flash `low`, `high`, `max`; GLM-5.3 `low`, `high`, `max`. Alibaba does not document levels for the other models, so they have none. "default" sends no effort: the model uses its own default.
- Cost: Token Plan counts a monthly quota, not dollars, so the cost per turn shows $0. The step limit still applies (see [Steps per turn](#steps-per-turn)).
- Output limit: Zeta sends none, so the model's own limit applies. The limit counts the thinking too, and a high effort can think for a long time. If the limit cuts an answer before it starts, the turn ends with an error that says so; use a lower effort.
- A change of the provider in `/model` starts a new session: the engines keep the history in different forms.
- History of the Zeta engine is only in memory: after a restart of the daemon, an Alibaba chat starts again. Long-term memory stays.

Netra:

- OpenAI-compatible API at `https://api.netra.sh/v1`. Get the key at app.netra.sh (API Keys). Netra uses a prepaid balance in USD; an empty balance gives HTTP 402.
- The model list, the context windows, the image support and the prices come from `GET /v1/models`, so a new Netra model shows in `/model` without a Zeta update. Zeta loads the list at start when a key is set, and again at each `/model`.
- Cost: Zeta counts the cost of each call from the token counts and the list prices (input, cached input, output). If the list did not load, the cost shows $0.
- Effort (`/effort`, `/model`): sent as `reasoning: { "effort": ... }`. DeepSeek V4.1 Flash takes `low`, `high`, `max` (`medium` is the same as `high`). The list does not give the levels, so a new model has no levels until Zeta adds them. "default" sends no effort.
- Thinking: the `reasoning_details` blocks go back unchanged in the next requests, as Netra requires for tool calls.
- Output limit, tools and history: as for Alibaba (above).

### Telegram daemon

`zeta setup gateway` can do steps 1 to 3 for you: it checks the bot token and saves the token and your settings.

1. Make a bot with [@BotFather](https://t.me/BotFather) and copy the token.
2. Put the token in `~/.zeta/secrets/keys.json`: `{ "telegram": "<token>" }`.
3. Put your Telegram user ID in `~/.zeta/config.json`:

   ```json
   { "telegram": { "owner": 123456789, "allow": [], "groups": [], "cwd": "D:/work" } }
   ```

   `allow` (optional): user IDs of allowed senders. `groups` (optional): chat IDs of groups where Zeta answers. `cwd` (optional): work folder; the default is the home folder.
4. Start: `zeta daemon` (from the repo: `bun run daemon`). Stop: Ctrl+C.

#### Run as a service (Linux, systemd)

On a server, run the daemon as a systemd service: it starts at boot and after a crash.

```sh
zeta service install     # as your own user, not root; sudo asks for your password
zeta service status
zeta service logs        # journalctl -u zeta -f
zeta service uninstall   # ~/.zeta stays
```

`install` writes `/etc/systemd/system/zeta.service`. The service runs as the user that installs it, with its `~/.zeta` and Claude sign-in. Run `install` again after you move the repo or update bun. Stop a `zeta daemon` that runs in a terminal first: two daemons with one bot token get a conflict.

In the service, the owner can send `/restart` in Telegram. The daemon stops, systemd starts it again, and Zeta sends "Zeta is back" to the chat or topic of the command. Turns that run stop.

#### Run at login (Windows)

On a Windows laptop, the same commands start Zeta after you log in, with no window, and again after a crash:

```sh
zeta service install     # no admin rights; Zeta starts now
zeta service status
zeta service logs        # ~/.zeta/logs/daemon.log, until Ctrl+C
zeta service uninstall   # ~/.zeta stays
```

`install` writes the value `Zeta` in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`. It runs `zeta daemon --supervise` in `conhost --headless`. The supervisor starts the daemon, and starts it again after `/restart` (1 s) or a crash (10 s). The output goes to `~/.zeta/logs/daemon.log`; at the start of the supervisor, a log larger than 5 MB moves to `daemon.log.1`. Run `install` again after you move the repo or update bun. If you turn off Zeta in Settings > Apps > Startup, Windows does not start it at login, but `status` still shows "on".

You can also run `zeta daemon --supervise` yourself in a terminal, on any system.

Zeta answers in private chats and in the groups in `groups`. Messages from unknown senders get no reply. Approval requests go to the chat or topic of the session; no answer in 5 minutes = deny. Approvals of allowed senders' sessions go to the owner's private chat.

While Zeta works, the chat shows "typing". Replies come as Telegram rich messages: headings, lists, tables and code blocks show formatted.

Topics: each topic is a separate session, in a forum group and in a private chat with topics (turn on threaded mode for the bot in @BotFather). Replies, job notices and approvals go back to the topic where the session is. A digest goes to the owner's private chat.

Groups: Zeta answers only a message that mentions the bot (`@your_bot`), replies to the bot, or is a command (`/status`, `/status@your_bot`). Each sender has a separate session in each topic, so an allowed sender never uses the owner's session. The owner has full rights in a group: other members can read the replies, so add only groups that you trust. If the bot gets no mentions, turn off privacy mode in @BotFather (`/setprivacy`) or make the bot an admin.

#### Photos, videos and documents

The owner and allowed senders can send photos, videos, video notes and documents (PDF, text and code files). The caption is the message text; in a group, the caption must mention the bot. An album becomes one message. The daemon saves the files in `~/.zeta/media/<date>/` and removes day folders older than 7 days when it starts.

- A bot can get files up to 20 MB. For a larger file, Zeta replies that it is too big. Send a shorter clip, or compress it first.
- The model reads images, but not video. For a video, Zeta asks first: "Extract up to 8 frames from each video with ffmpeg?" (Yes / No buttons; only the sender can answer; no answer in 5 minutes = no). With yes, the model gets the frames as images; it does not get the audio. With no, the model gets a note that it did not get the video. Install [ffmpeg](https://ffmpeg.org) (`ffmpeg` and `ffprobe` on the PATH) for this; without it, the model gets a note.
- Anthropic (Agent SDK): the images stay in the session and go to the model again with each next message, so they cost tokens. Send `/new` when you are done with them. The reply after a photo or video tells you this.
- Alibaba (Zeta engine): an image goes to the model with its message and your next 3 messages. Then it becomes a text line and costs no tokens. See [Session history](#session-history).
- Documents:
  - A text or code file goes into the message as text.
  - Anthropic (Agent SDK) reads a PDF of up to 100 pages as a PDF: text, tables and pictures. Like images, the PDF stays in the session until `/new`.
  - Alibaba (Zeta engine), and a PDF of more than 100 pages, get the text of the PDF. A scanned PDF has no text: the model gets a note.
  - A long text is cut after 500 lines. The model gets the path of the full text and can read the rest with `Read`.
  - Other files (example: `.docx`, `.zip`) are not read: the model gets a note. A photo sent as a file is a photo.
  - A document from an allowed sender is untrusted (05): the model gets its text only, and the session enters guarded mode.

The CLI does the same: `@photo.png`, `@clip.mp4` or `@report.pdf` in a prompt attaches the file after a policy check, and the video question is a `[y/N]` prompt.

#### Scheduler

Ask Zeta in the chat, for example "every weekday at 08:00, send my agenda" or "check the deploy in 30 minutes". The agent makes the job with `schedule_task`. `/jobs` lists the jobs, `/jobs rm <id>` cancels one.

Each notice says why it was sent. `/mute <type>` stops the notices of that type, `/unmute <type>` starts them again. Optional settings in `~/.zeta/config.json`:

```json
{
  "timezone": "America/New_York",
  "scheduler": { "quietHours": { "start": "22:00", "end": "07:00" }, "maxPerHour": 4, "digestMinutes": 60, "heartbeatMinutes": 30 }
}
```

`timezone`: your IANA time zone, when you are in another zone than the machine that runs Zeta. Cron times, quiet hours, follow-up times and the date that the agent sees use it, in the daemon and in the CLI. Undefined = the system time zone. The daemon does not start with a name that is not known.

#### Session history

Sessions on the Zeta engine (Alibaba) keep their history in memory. A daemon restart starts each chat again with an empty history. Zeta keeps the history small:

A turn is one message of yours and all the work and replies for it.

- Images: an image goes to the model in its turn and the next 3 turns. Then it becomes a text line.
- Old tool outputs: when a request uses half of the compaction limit, the long tool outputs of turns before the last 3 become a short note with a `read_output` handle, and their thinking text goes.
- Compaction: when a request uses `compactPercent` of the model's context window (default 70%), or after `idleHours` without a message (default 6), the old turns become one summary (goal, done, open work, decisions, files, your corrections). The last 2 turns stay as they are. The smol model writes the summary; when its context window is smaller than the default model's, the default model writes it.
- `/compact` (Telegram and CLI) compacts now. `/status` in Telegram and the line after each CLI turn show the size of the last request and the cached part, for example `82K / 1M tokens (8%) · 91% cached`.

The context window of a model comes from [models.dev](https://models.dev) (cached for 7 days), else 128K. Set your own values in `~/.zeta/config.json`:

```json
{
  "session": { "compactPercent": 70, "idleHours": 6 },
  "contextWindows": { "alibaba/qwen3.8-max": 262144 }
}
```

You can also ask Zeta, for example "compact the history at 50%". `idleHours: 0` turns the idle compaction off. The Agent SDK (Anthropic) keeps and compacts its own history: these settings do not apply to it.

#### Steps per turn

One step is one model call. A turn stops after 100 steps, in all modes and on both engines (Zeta engine and Agent SDK). Set another limit in `~/.zeta/config.json`:

```json
{
  "limits": { "maxSteps": 150 }
}
```

The value must be a whole number of 1 or more; another value uses 100. The cost limit ($0.50 for chat and assistant, $2 for coding and background) and the time limit (10 minutes, background 60) stay, and they can stop a turn before the step limit.

#### Change settings while the daemon runs

You can tell Zeta in the chat, for example "I am in New York now". Zeta changes the setting with `settings_set`; a change of `~/.zeta/config.json` always needs your approval (Approve button in Telegram, a prompt in the CLI). You can also edit the file yourself.

The CLI also watches the file: `timezone`, `memoryAuto`, `session`, `contextWindows` and `limits` apply at once, and the CLI shows one line. Models, efforts and steer in the CLI come only from `/model` and `/steer`.

The daemon watches the file and sends you a message for each change:

- `timezone`, `scheduler`, `memoryAuto`, `session`, `contextWindows`, `limits`, models and efforts apply at once. A new time zone also moves the next run of each cron job.
- `telegram` (owner, allowed senders, groups, work folder) applies only after a restart. The old values stay in use until then.
- A file with an error (bad JSON, a time zone that is not known) changes nothing. The old settings stay.

Inside the quiet hours, only urgent notices go now; the other notices wait for the digest. `heartbeatMinutes: 0` turns the heartbeat off.
