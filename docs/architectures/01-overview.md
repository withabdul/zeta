# 01 — System Overview

## Goals

- One harness for two use modes: **assistant** (chat channels, schedules, personal tasks) and **coding** (repository work).
- Low token cost per solved task, with no loss in task success.
- Safe by default: the model cannot do outward or destructive actions without a policy check.
- Every component is testable without a live model (deterministic fakes).

- Low resource use: daemon idle RAM < 500 MB, near 0% CPU at idle (00).

## Resource budget

| State | Target |
| :--- | :--- |
| Idle (no turn running) | RAM < 500 MB, CPU near 0%. Heartbeat checks are plain code. |
| Under load | Concurrent turns limited (default 3). Workers start on demand and stop after use. |

Rules:

- No sandbox in v1 (D8). When a sandbox is added later: no always-on container, because Docker Desktop on Windows uses a lot of RAM by itself. Start it only for a command and stop it after an idle timeout.
- All persistent agents are logical agents in one daemon, not separate processes (09).
- The trace store writes to SQLite and rotates old traces to files. No in-memory trace growth.
- Measure the baseline of OpenClaw / Hermes on the owner's machine, and record Zeta's numbers in the eval results (08).

## Non-goals (first version)

- Local model support. The provider adapter allows it later.
- GUI desktop control.
- Multi-tenant hosting.

## Process model

Zeta runs as one long-running **daemon** process. A thin **CLI** connects to the daemon. Heavy or untrusted work runs in child **workers**.

```mermaid
flowchart LR
    subgraph Channels
        CLI[CLI client]
        TG[Telegram]
        WA[WhatsApp / others]
    end

    subgraph Daemon[zeta daemon]
        GW[Gateway<br/>channel adapters]
        SM[Session manager<br/>one queue per session]
        SCH[Scheduler<br/>heartbeat, cron, triggers]
        LOOP[Agent loop]
        CTX[Context assembler]
        POL[Policy engine]
        TR[Tool registry]
        MEM[(Memory store<br/>SQLite + FTS5)]
        LOG[(Trace store)]
    end

    subgraph Workers
        SUB[Subagent runs]
        SBX[Shell runner<br/>host process, v1]
        WEB[Fetch / browse]
    end

    PROV[Provider adapter<br/>Anthropic / OpenAI / Google]

    CLI --> GW
    TG --> GW
    WA --> GW
    GW --> SM
    SCH --> SM
    SM --> LOOP
    LOOP --> CTX
    CTX --> MEM
    LOOP --> PROV
    LOOP --> POL
    POL --> TR
    TR --> SBX
    TR --> WEB
    TR --> SUB
    TR --> MEM
    LOOP --> LOG
```

## Components

| Component | Responsibility | Doc |
| :--- | :--- | :--- |
| Gateway | Convert channel messages to one internal `InboundEvent` type. Send replies back. | 06 |
| Session manager | Map events to sessions. Run one turn at a time per session (serial queue). | 06 |
| Scheduler | Make events from heartbeat, cron rules, and external triggers. | 06 |
| Agent loop | Run the model / tool cycle for one turn. Stop on limits. | 02 |
| Context assembler | Build the request: cached prefix + dynamic context + history window. | 02, 03 |
| Provider adapter | One interface over provider SDKs. Native tool calls. Cache control. | 02 |
| Tool registry | Tool definitions (Zod schemas), handlers, risk level, mode allowlist. | 02 |
| Policy engine | Allow, deny, or ask for approval before each tool call. Track guarded mode. | 05 |
| Memory store | Facts, preferences, episodes, summaries. Retrieval and invalidation. | 04 |
| Subagent runner | Run a child loop with a clean context. Return a summary. | 07 |
| Skills loader | Load skill metadata at start, full skill body on demand. | 07 |
| Trace store | Store each request, tool call, cost, and result for eval and debug. | 08 |

## Data flow for one turn

1. A channel message or a scheduler event arrives as an `InboundEvent`.
2. The session manager puts it in the session queue.
3. The context assembler builds the request. It reads relevant memory (04) and the history window (03).
4. The agent loop sends the request to the provider adapter.
5. For each tool call in the response:
   1. The registry validates the arguments with the Zod schema. An invalid call returns a short error to the model. No retry text in the prompt.
   2. The policy engine decides: allow, deny, or ask the owner.
   3. The handler runs. The output goes through the observation windower (03).
6. The loop continues until the model gives a final answer, or a limit stops it (steps, tokens, cost, time).
7. The gateway sends the answer. The trace store saves the turn. The memory writer runs after the turn (04).

## Suggested package layout

```
zeta/
  packages/
    core/        # loop, context, provider adapter, registry, policy
    memory/      # store, retrieval, invalidation
    gateway/     # channel adapters, session manager
    scheduler/   # heartbeat, cron, triggers
    tools/       # built-in tools (fs, shell, web, memory, messaging)
    runner/      # shell and worker runner (sandbox later)
    evals/       # eval harness and task suites
  apps/
    daemon/
    cli/
  docs/
```

Runtime: **Bun** (D1). Bun workspaces for the packages, `bun:sqlite` for all SQLite storage, `bun test` for tests. No native SQLite addon is needed.

Other library choices (provider SDKs, channel libraries, Zod version) are candidates only. Verify each one with current docs (Context7) at scaffold time, and check that it works on Bun under Windows.
