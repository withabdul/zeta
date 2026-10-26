# Zeta Roadmap

Status date: 2026-10-27. Design: [architectures/](architectures/README.md).

## Done

- Architecture docs 00–09 and owner decisions D1–D11.
- `packages/core`: engine interface, Zeta loop, provider interface, tool registry, policy engine, output windowing, loop guard, budget.
- `packages/claude-agent`: `AgentSdkEngine` with the Zeta system prompt, policy and tools.
- `packages/tools`: Glob tool that reads `.gitignore` outside git repositories.
- `packages/memory`: step 1 of item 1 below.
- `apps/cli`: REPL, `/model`, `/effort`, `@file` hints, markdown render, transcript (Ctrl+O), steer and queue while the agent works, global `zeta` command.

## Next

Items are in work order. Items that need paid API usage are marked **($)**.

### 1. Memory — `packages/memory` (04)

Step 1 (done):
- SQLite store (`bun:sqlite`) at `~/.zeta/memory.db`: `facts` and `episodes` tables, FTS5 index, namespaces.
- One current value per subject, enforced by the unique index (P19).
- Tools: `memory_search`, `memory_write`, `memory_replace`, `memory_invalidate`. Change and forget need owner approval.
- Profile block in the per-turn context. `Session.prefs` filled from owner preferences.
- `/memory` CLI command to list, set, forget and show history.

Next steps:
- Memory writer after each turn (needs a model call per turn).
- Read path tiers: lookup, targeted, deep.
- Episode writing.
- Preference binding in tool defaults.
- Views: generate `USER.md` and `MEMORY.md` from the store, import owner edits back.
- Decay and archive rules.

### 2. Gateway and Telegram — `packages/gateway`, `packages/scheduler`, `apps/daemon` (06, D10)

- Daemon process, sessions per channel.
- Telegram channel with sender allowlist (D2).
- Heartbeat, triggers, interrupt policy.

### 3. CLI and tools polish — `apps/cli`, `packages/tools`

- More tools in `packages/tools`.
- Fixes found in daily use.

### 4. Second engine — Zeta loop over the Messages API (02, D11) **($)**

- Provider adapter for the Messages API.
- Needs a paid API key to test.

### 5. Eval harness — `packages/evals` (08) **($)**

Last item. Reason: no funding yet for eval runs. One experiment can need 180 runs (30 tasks × 3 runs × 2 variants).

- Turn traces.
- Minimal first version: `coding-small` with about 10 tasks, one experiment (windowing head vs head + tail).
- Then: other suites, baseline for OpenClaw and Hermes, model per role (D9).
- Check the 4 papers from S2 that are not checked yet.
