# 03 — Context Budget, Observation Windowing, Compaction

## Why

Long agent trajectories decrease task success, also in recent frontier models. Agents loop, lose the goal, and fail to stop. Their own old outputs act as distractors. (P12, P13, P16. P14 gives a weak theory link.)

A large context window is a limit, not a target.

## Context budget

Each turn type has a soft budget for the **non-cached** part of the request (blocks 5–7 in 02). These numbers are starting values. The eval (08) tunes them.

| Turn type | Soft budget | Hard limit action |
| :--- | :--- | :--- |
| Chat reply | 8K | Compact history |
| Assistant task | 24K | Compact, or delegate to subagent |
| Coding step | 40K | Compact, or delegate to subagent |
| Subagent | 24K | Return early with partial result |

The context assembler measures tokens (provider count API or local estimate). When the request is above the soft budget, it runs these steps in order until the request fits:

1. Drop old tool outputs that are already summarized (keep the call, replace the output with a one-line stub + handle).
2. Shrink retrieved memory to the top-k most relevant items.
3. Run compaction on the oldest part of the history.

## Observation windowing

Every tool output goes through the windower before it enters history.

```
[exit 1] run_shell: npm test   (1,842 lines, full output: out_7f3a)
--- head (20 lines) ---
...
--- tail (40 lines) ---
...
Use read_output("out_7f3a", start, end) to see more.
```

- Full output is saved to disk with a handle. `read_output` reads a range.
- Default: head 20 + tail 40 for shell. Line range for files. Top 10 for search.
- Known noisy formats get a filter (package manager progress lines, ANSI codes, repeated stack frames).
- Web pages: convert to text, remove navigation and scripts, then window. Web content puts the session in guarded mode (05).

## History window and stubs

Old tool outputs are a main distractor source (P12). Experiment 4 in 08 measures the effect. After a tool result is older than N steps and the model has replied to it, the assembler replaces the output with a stub:

```
[tool output removed: read_file src/app.ts 1-120, handle out_19c2]
```

The tool call stays. The model can read the handle again if it needs it.

Stubbing changes history, which breaks the cache for history after that point. To limit cache loss, stub in batches (example: every 10 steps), not every step.

## Compaction

Compaction converts old history into a structured summary. A cheap model (`compactor` role) does it.

Trigger: assembler is above budget after stubbing, or the session has been idle for a long time and restarts.

Output format (structured, not prose):

```yaml
goal: <current user goal, one line>
done:
  - <fact or result>
open:
  - <unfinished step>
decisions:
  - <decision + reason>
files_touched: [<path>, ...]
user_corrections:
  - <what the user corrected>
handles: [out_7f3a, ...]
```

Rules:

- Keep the user's own words for goals and corrections. Do not paraphrase them.
- The summary goes to block 5 (second cache breakpoint).
- The full old history stays in the trace store. It is never sent again unless the owner asks.
- After compaction, the assembler adds the last K messages verbatim, so the model sees recent detail.

## Reset vs compaction (per model)

Compaction keeps continuity, but it does not give the model a clean start. Some models show "context anxiety": they stop work too early when they think the context is almost full. For these models, a **reset** works better: start a new session with an empty context and a structured handoff file. (S1: Sonnet 4.5 needed resets; Opus 4.5 did not.)

Zeta supports both strategies. The config sets one per model:

```yaml
models:
  main:
    context_strategy: compact      # compact | reset
    reset_at: 0.6                  # reset: fraction of budget that triggers a reset
```

Reset procedure:

1. The agent writes the handoff file (same fields as the compaction summary, plus `next_steps`).
2. The harness closes the session and opens a new one with the same frozen prefix.
3. The new session receives the handoff file as its first dynamic block.

Experiment 9 in 08 selects the strategy for each model. Run it again when the model changes.

## Implementation status (2026-10-28)

The Zeta engine (`packages/core/src/compact.ts`, `ZetaEngine.beforeTurn`) has a first, simpler version. The Agent SDK engine keeps and compacts its own history; Zeta does not change it.

| Design | Now |
| :--- | :--- |
| Soft budget per mode (8K–40K, non-cached part) | Owner decision: a percent of the model's context window (`session.compactPercent`, default 70), measured with the provider's `prompt_tokens` of the last request. The window comes from `contextWindows` in config.json, else models.dev, else 128K. |
| Stubs for old outputs, in batches | Above half the limit: tool outputs of 400 characters or more, in turns before the last 3, become `[old output of <tool> removed … read_output("out_x", 1, 200) …]`. The full text goes to the `OutputStore`. The reasoning of these turns goes. Media of turns before the last 3 always become text lines. |
| Compaction with the `compactor` role | The smol role. When its context window is smaller than the default model's, the default model compacts (owner decision). Triggers: the limit, idle time (`session.idleHours`, default 6; the daemon checks every 10 minutes), and `/compact`. |
| Summary in block 5 | The summary is the first history message (`<summary>…</summary>`, a user message). It stays the same until the next compaction, so it is part of the cached prefix. No change to `ModelRequest`. The last 2 turns stay verbatim. |
| Trace store for old history | Not done: the old messages are dropped. No resume after a restart (owner decision). |
| Explicit cache breakpoints | Not done: Alibaba's implicit cache (common prefix). `/status` shows the cached percent so the owner can measure it. |
| `context_strategy: reset` | Not done. |

## Activity and event logs (P16)

Assistant mode receives events (scheduler, channels, file changes). Never send raw event logs to the model. A daily job converts events into one-line structured records:

```
2026-10-25 09:10 | calendar | meeting "design review" moved to 14:00
```

Retrieval (04) selects only the relevant records for a turn.
