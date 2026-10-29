# 02 — Agent Loop, Provider Adapter, Tools

## Engines (D11)

An `Engine` runs one turn. Zeta has two:

| Engine | Loop | Zeta controls | Claude Code controls |
| :--- | :--- | :--- | :--- |
| `ZetaEngine` (`@zeta/core`) | `runTurn` below, over a `Provider`. First provider: `OpenAiProvider` (`@zeta/openai`) for Alibaba Model Studio Token Plan | Everything in this doc and in 03 | — |
| `AgentSdkEngine` (`@zeta/claude-agent`) | Claude Agent SDK `query()` | System prompt, per-turn context, policy (PreToolUse hook + `canUseTool`), Zeta tools (in-process MCP server), guarded mode, budget limits (`maxTurns`, `maxBudgetUsd`), session resume | Loop, built-in tools, compaction, prompt caching, output handling |

Rules for `AgentSdkEngine`:

- Zeta policy runs in the `PreToolUse` hook, because Claude Code calls `canUseTool` only for calls it has not approved. `canUseTool` reuses the hook decision, so the owner is not asked twice.
- Isolation from the host Claude Code setup: `settingSources: []`, `strictMcpConfig: true`, auto memory off, claude.ai connectors off.
- System prompt: Zeta's own static `CORE_PROMPT` (`prompt.ts` in `@zeta/core`), not the `claude_code` preset. The preset is Claude Code's identity, coding guidance, and human-in-the-loop permission model; Zeta has its own identity, modes, and policy engine. The core prompt has no per-turn values, so the prefix stays cached.
- Per-turn context (block 7 below): `contextBlock()` puts a `<context>` block (mode, mode role text, local date/time, cwd, platform, guarded state) in front of the user message. Only the request gets it; `Session.history` keeps the owner's text. A mode change does not break the cache.
- Built-in tools are limited to a list (`DEFAULT_BUILTIN_TOOLS`). Unknown tools are treated as `external` (owner approval).
- Known gap: the built-in `Grep` can show lines from secret files when it searches a folder. Replace it with a Zeta `search` tool that skips secret files.
- Auth: the SDK uses `ANTHROPIC_API_KEY` or the Claude login on the machine. The SDK docs say: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK." Zeta is for the owner only (00) and is not offered to others. The owner decides if subscription use fits the terms.
- Each session starts a Claude Code process. Measure its RAM against the 500 MB target (01).
- `complete()` is a one-shot call for small background work (`Completer` in core): no tools, no MCP servers, session not saved, `outputFormat: json_schema`, `maxTurns` 3, `maxBudgetUsd` 0.1. The memory writer (04) uses it.

Rules for `ZetaEngine`:

- Same core prompt as the Agent SDK engine (`corePrompt()` in `@zeta/core`, without the TodoWrite line) and the same `<context>` block. The per-turn blocks go in front of the last user message of the request; `Session.history` keeps the owner's text.
- Tools: the Agent SDK has its own built-in tools; the Zeta engine gets Zeta's: `Read`, `Write`, `Edit`, `Grep`, `Bash`, `WebFetch`, `read_output` (`engineTools()` in `@zeta/tools`), plus Glob, memory, scheduler and settings tools. Same names, so the prompt and the policy rules are the same. `Grep` skips secret files in a folder search. `Bash` runs in the platform shell (PowerShell on Windows) with a clean environment: no API keys. Allowed senders get `WebFetch` only.
- Steer: messages typed while the turn runs go in as one user message after the tool results of the round (`STEER_NOTE` in front).
- Progress: `onEvent` gets the text, each tool call and each result. The CLI shows them as with the Agent SDK.
- Thinking text (`reasoning_content`) stays in the assistant message of history and goes back in the next requests: Qwen 3.8, DeepSeek, GLM and Kimi need it. Netra gives `reasoning` and `reasoning_details`: the details (`Message.reasoningDetails`) go back unchanged, in place of `reasoning_content`. Compaction removes old reasoning and details together.
- `/stop`: the signal goes into the HTTP request. A tool call that has not started gets a "skipped" result, so the history stays valid.
- Effort: `ModelRequest.effort`, sent as `reasoning_effort` (Netra: `reasoning: { effort }`, option `effortField`). `ZetaEngineOptions.efforts(model)` lists the levels of a model; the engine sends no other level, because the API rejects it. The default sends nothing.
- Cost: Token Plan counts a monthly quota, so `costUsd` is 0. Netra is paid per token: `OpenAiOptions.price(model)` gives the list price, and `callCost` counts input, cached input and output. The step and time limits of the mode stay.
- Output limit: Alibaba and Netra get no `max_completion_tokens` (`sendMaxTokens: false`): the limit counts the thinking, and the loop's 4096 would cut the answer. `finish_reason: "length"` with no text and no tool calls is an error, not an empty answer.
- History is in memory only. A daemon restart loses it (ROADMAP item 1).

## Model roles (D9)

Each kind of work has a model role. The owner sets the model of each role in the `/model` picker (`r` moves to the next role). Saved in `~/.zeta/config.json`: `provider` / `model` for `default`, `roles.smol` for the other. An unset role uses the default model. Effort is saved per model, so a role uses the effort of its model.

| Role | Used for |
| :--- | :--- |
| `default` | The main agent turn, also with images |
| `smol` | Small background work: memory writer now; router and compactor later |

There is no `vision` role (owner decision 2026-10-27): most models read images now, so the default model gets them. An old `roles.vision` in config.json has no effect.

D9 stays open for the eval: which model is best per role. Until then the owner picks.

## Media input

A turn takes a `UserInput`: the sender's text and optional `Media` (`kind` image, video or document, `path`, `mime`). The types are provider-neutral; each engine converts them to its provider's format. Each engine states what its model reads in `Engine.accepts` (`{ image, video, pdf? }`).

`prepareInput(input, accepts, { ask, frames, pdfText }, { untrusted })` (core) runs before the turn, in queue order:

- An image the model reads (PNG, JPEG, GIF, WebP) stays. Other image formats, or a model with no images: a note in the text.
- A video goes as it is to a model that reads video. Else Zeta asks the sender one question for all videos of the message: "Extract up to 8 frames with ffmpeg?" Only after yes, `extractFrames` (`@zeta/runner`) takes up to 8 frames (one per second, evenly spread, max width 1280) and the model gets them as images with a note of their times. No, no answer, or an ffmpeg error: a note. The audio is never read.
- A document (owner decision 2026-10-28). The type comes from the first bytes, not from the name: `%PDF-` is a PDF; no NUL byte in the first 8000 bytes is text; else a note ("format not supported").
  - A PDF of up to `PDF_PAGES_MAX` (100) pages goes as it is to a model that reads PDF (`accepts.pdf`). 100 is the Claude limit per request when the context window is under 1M tokens.
  - Else the model gets the text of the PDF: `pdfText` (`@zeta/runner`, unpdf: PDF.js in JavaScript, no program to install). A PDF with no text (a scan) or a PDF that unpdf cannot read: a note.
  - Text goes into the message in a `<file name="…" pages="…">` block, cut at `TEXT_LIMITS` (500 lines, 100k characters; the same limits as `@file` in the CLI). A cut block names the file with the full text (the file, or `<file>.txt` next to a PDF) so the model can read the rest with `Read`.
  - `untrusted` (the sender is not the owner, 05): never as a PDF; the block is in `<untrusted source="document …">`, the text cannot close the block, and the cut note has no path (allowed senders have no `Read`). The result has `untrusted: true`, and the daemon puts the session in guarded mode.
- The notes and the document blocks go into the text, so the model knows what it did not get. The memory writer gets the sender's own text, without the notes and the blocks.

`AgentSdkEngine.accepts` = images and PDF, no video. Text only: the prompt stays a string. With images or PDF files: one streaming-input message with base64 image and document blocks (the SDK takes them only in streaming input). The SDK keeps them in its session history, so they go to the model again with each next message until `/new`; the reply after such a turn says so. `ZetaEngine.accepts` comes from the provider: `alibabaAccepts` gives images for vision models, no video and no PDF.

## Agent loop

One turn = one call to `runTurn(session, event)`. The loop is plain code. It does not depend on the model to stop.

```ts
async function runTurn(s: Session, ev: InboundEvent): Promise<TurnResult> {
  const budget = Budget.forTurn(s.mode, ev.kind);      // steps, tokens, cost, wall time
  s.history.append(userMessage(ev));

  while (true) {
    const req = assemble(s, budget);                    // see "Prompt layout"
    const res = await provider.generate(req);
    budget.charge(res.usage);
    s.history.append(res.message);

    if (res.toolCalls.length === 0) return done(res);
    if (budget.exhausted()) return stopped("budget", res);

    const results = await runToolCalls(s, res.toolCalls); // validate -> policy -> execute -> window
    s.history.append(toolResults(results));

    if (loopGuard.detect(s.history)) return stopped("loop", res);
  }
}
```

### Stop conditions (in code)

| Condition | Default | Action |
| :--- | :--- | :--- |
| Max steps per turn | 100 in all modes (config.json `limits.maxSteps`) | Stop, tell the owner what is done and what is not |
| Max cost per turn | set per mode | Stop and ask to continue |
| Wall time | 10 min foreground | Move work to a background task (06) |
| Loop guard | same tool + same args 3 times, or same error 3 times | Stop or inject one short hint |

The loop guard is a direct answer to P12 and P13: long trajectories make agents repeat steps and fail to stop.

### Failure traces become code (P4, P5)

The trace store (08) groups failed tool calls by pattern. When a pattern repeats, a developer adds a **guard** or **fixer** in code:

- Guard: block a known bad action before it runs (example: edit on a file the model did not read in this session).
- Fixer: repair a known bad argument without a model call (example: relative path to absolute path, wrong line range clamped to file length).

Guards and fixers live in `packages/core/guards/`. Each one has a test from a real trace.

## Provider adapter

One interface. Each provider has an adapter. The loop never imports a provider SDK.

```ts
interface Provider {
  generate(req: ModelRequest): Promise<ModelResponse>;
  stream?(req: ModelRequest): AsyncIterable<ModelEvent>;
  countTokens?(req: ModelRequest): Promise<number>;
}

interface ModelRequest {
  model: string;
  prefix: { tools: ToolDef[]; system: string };   // stable, cached
  dynamic: ContextBlock[];                         // memory, mode, time — after cache breakpoint
  history: Message[];
  maxOutputTokens: number;
  toolChoice?: "auto" | "none" | { name: string };
}
```

- Native tool calling for every provider. The adapter converts `ToolDef` (Zod) to the provider schema.
- The adapter sets cache markers where the provider supports explicit caching. Where caching is automatic, the adapter keeps the prefix byte-identical.
- Model per role: `main`, `subagent`, `compactor`, `router`. The config maps each role to a provider and model.

## Prompt layout and cache

Order from top to bottom. Items higher in the list change less often.

| # | Block | Changes when | Cached |
| :--- | :--- | :--- | :--- |
| 1 | Tool definitions (full fixed set) | Release of a new Zeta version | yes |
| 2 | System prompt: core rules (short) | Release | yes |
| 3 | Persona (`SOUL.md`, distilled) | Owner edits it (applies at next session) | yes |
| 4 | Skills index (name + one line each) | Skill install / remove (next session) | yes |
| — | **cache breakpoint** | | |
| 5 | Session summary (from compaction) | Compaction | yes, second breakpoint |
| 6 | History window | Every step | partial (provider dependent) |
| 7 | Dynamic context: current mode, date/time, retrieved memory, channel info | Every turn | no |

Rules:

- No timestamp, random ID, or per-turn value in blocks 1–4.
- Owner edits to persona or skills apply at the **next** session. The current session keeps its frozen copy.
- Dynamic context goes near the end of the request, close to the user message. This uses the recency effect (P11) and keeps the prefix stable.

## Tool registry

```ts
interface ToolSpec<A> {
  name: string;
  description: string;          // one or two short sentences
  args: ZodSchema<A>;
  risk: "read" | "write-local" | "external" | "destructive";
  modes: Mode[];                // modes where the tool is allowed
  output: { maxLines: number; keep: "head" | "tail" | "head+tail" };
  defaults?: (ctx: ToolContext) => Partial<A>;   // preference binding, see 04
  run(args: A, ctx: ToolContext): Promise<ToolOutput>;
}
```

### Mask, do not remove

The provider receives **all** tools for the session. When the current mode does not allow a tool, the policy engine returns `tool_not_available_in_mode: <mode>`. The tool list never changes during a session, so the cache stays valid.

Modes: `chat`, `assistant`, `coding-discovery`, `coding-edit`, `background`. The mode is a value in dynamic context (block 7), not a different system prompt. Each mode has a short role text (`MODE_PROMPTS`) that goes in the same block.

### Tool interface rules (P3, ACI)

- File read: line range required above a size limit. Return line numbers.
- Search: paginated, max N results, return path + line + short excerpt.
- Edit: exact string replacement or unified diff. Never full file rewrite above a size limit.
- Shell: return exit code + windowed output + handle to full output (03).
- Every error message tells the model what to do next, in one line.

### Starter tool set

| Tool | Risk | Modes |
| :--- | :--- | :--- |
| `read_file`, `list_dir`, `search` | read | all except chat |
| `edit_file`, `write_file` | write-local | coding-edit, assistant |
| `run_shell` | write-local or destructive (classified per command) | coding-*, assistant |
| `web_fetch`, `web_search` | read (output starts guarded mode, see 05) | all |
| `memory_search` / `memory_write` / `memory_replace`, `memory_invalidate` | read / write-local / destructive (owner approves) | all |
| `send_message` | external | assistant, background |
| `schedule_task` | write-local | assistant |
| `spawn_subagent` | read (child has its own policy) | all except chat |
| `load_skill` | read | all |
| `read_output` | read | all (reads a saved full output by handle) |
