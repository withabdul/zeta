# 09 — Agent Lineage: Agents That Create Agents

## Goal

From 00: a Zeta agent can orchestrate other agents and can create new agents. A new agent can be a **mother** (it can also create agents and orchestrate) or a **child** (it does work and reports back). An agent can run **independent** (own goals, schedule, channel) or **orchestrated** (works under its parent).

## Agent kinds

| Kind | Lifetime | Identity and memory | Can create agents | Doc |
| :--- | :--- | :--- | :--- | :--- |
| Ephemeral subagent | One task, then discarded | None. Clean context only. | Limited (depth 2) | 07 |
| Persistent child | Until retired | Own name, persona, memory namespace | No | this doc |
| Persistent mother | Until retired | Own name, persona, memory namespace | Yes | this doc |

The root agent is **Zeta** (a mother, created at install, owned by the owner).

Each persistent agent also has a **mode**:

- `orchestrated`: receives work only from its parent. Reports to its parent. No channel to the owner.
- `independent`: has its own goals and schedule. Can have its own channel conversation with the owner (example: its own Telegram thread or bot). Still has a parent for permissions and budget.

## Runtime: logical agents, one process

All persistent agents run **inside the one daemon** as logical agents. An agent is a set of records: sessions, scheduler entries, memory namespace, policy, budget. It is not a separate OS process.

Reason: the idle RAM target is < 500 MB (00). Ten agents as ten processes would break it.

- A global limit controls concurrent turns (default 3). Other turns wait in a queue.
- Heavy work (shell, code, browse) runs in workers or host child processes (05), started on demand.

## Agent registry

```sql
CREATE TABLE agents (
  id          TEXT PRIMARY KEY,
  name        TEXT UNIQUE NOT NULL,
  parent_id   TEXT REFERENCES agents(id),   -- NULL only for root
  role        TEXT NOT NULL,                -- mother | child
  mode        TEXT NOT NULL,                -- orchestrated | independent
  purpose     TEXT NOT NULL,                -- one paragraph
  persona     TEXT,                         -- path to distilled persona file
  memory_ns   TEXT NOT NULL,                -- memory namespace
  caps        TEXT NOT NULL,                -- JSON capability set
  budget      TEXT NOT NULL,                -- JSON: cost per day/month, max concurrent turns
  channels    TEXT,                         -- JSON, independent mode only
  status      TEXT NOT NULL,                -- active | paused | retired
  depth       INTEGER NOT NULL,
  created_by  TEXT NOT NULL,                -- owner | agent:<id>
  created_at  TEXT NOT NULL
);
```

Each agent also has a folder for its plain files (persona, skills, task state from 06):

```
~/.zeta/agents/<name>/
  agent.yaml     # human-readable view of the registry row; owner can edit
  SOUL.md        # persona (distilled)
  skills/        # agent-specific skills
  tasks/         # background task state (06)
```

## Creating an agent

Tool: `create_agent(spec)`. Only mothers have it.

```ts
create_agent({
  name: string,
  role: "mother" | "child",
  mode: "orchestrated" | "independent",
  purpose: string,
  caps: Capability[],            // must be a subset of the creator's caps
  budget: { dailyUsd: number; monthlyUsd: number },  // taken from the creator's budget
  persona?: string,
  schedule?: CronRule[],
  shareFacts?: string[],         // fact subjects to copy into the new agent's memory
})
```

Code checks (not the model):

| Check | Rule |
| :--- | :--- |
| Capabilities | `spec.caps ⊆ creator.caps` |
| Budget | Sum of children budgets ≤ creator's budget. The child budget is carved out of the parent budget. |
| Depth | `creator.depth + 1 ≤ 10` (owner decision D7) |
| Count | Live agents ≤ 10 (owner decision D3) |

Agent creation needs **no owner approval**, for all roles and modes (owner decision D4). The owner gets a notice for each new agent: name, role, mode, purpose, capabilities, budget. The owner can pause or retire it at once.

Owner approval is needed only for the always-approval actions (05): deploy, read of secret files, and folder or mass delete. This applies to every agent.

## Permissions

### Invariant

**An agent never has more capabilities than its parent**, except for capabilities the owner granted directly.

### Request flow

```mermaid
flowchart TD
    C[Child needs capability X] --> R[request_permission X, reason]
    R --> P{Parent has X<br/>and X is delegable<br/>and request not from guarded mode?}
    P -->|yes| D{Parent agent decides}
    D -->|grant| G[Child gets X<br/>scope + expiry recorded]
    D -->|deny| N[Denied, reason to child]
    P -->|no| O[Owner approval]
    O -->|approve| G2[Child gets X as owner grant]
    O -->|deny| N
```

Rules:

1. The **code** checks first: does the parent hold X? Is X delegable? Was the request made in guarded mode (05)? Only when all checks pass does the parent agent's model decide.
2. If the parent cannot decide (it does not hold X, X is not delegable, or the request was made in guarded mode), the request goes to the **owner**. It does not go to the grandparent: a grant from the grandparent would give the child more than its parent.
3. Each grant has a scope (example: `run_shell` only for `bun test` in one repo) and an expiry. Default expiry is 7 days. A grant can also be lifetime (`expiry: never`) (owner decision D6). A lifetime grant still ends when the parent loses the capability (rule 6).
4. **Owner-only capabilities** are never delegable: change policy rules, payments, read secrets, change any agent's capabilities or budget. Deploy, read of secret files, and folder or mass delete always need owner approval at the time of the action (05), even when the agent holds the capability.
5. An agent can never change its own capabilities, budget, or policy, or those of its ancestors.
6. Revoke cascades: when a parent loses X, all descendants lose X (except owner grants).

Why the code check comes before the model: a child that read untrusted content can try to convince its parent with a prompt injection. The guarded mode check moves those requests to the owner.

## Memory

From the owner decision: **separate memory per agent, with explicit sharing.**

- Each agent has its own namespace in the memory store (04): facts, episodes, skills.
- **Owner profile** (name, timezone, language) is readable by all agents by default. Only the owner can edit it.
- `share_facts(subjects, toAgent)`: copies facts into the other agent's namespace with `source = agent:<id>`. Shared facts have lower priority than `owner_said` facts and can never override them.
- A child reports back through its result (`result.md`, 06). The parent's memory writer decides what to keep.
- When an agent retires, its memory is archived, not deleted. The owner can delete it.

## Communication

- Agent-to-agent messages use a mailbox in SQLite. A message becomes an `InboundEvent` with `kind: "agent_message"`.
- The sender trust label is `agent:<id>`. It is **not** `owner`. A message from another agent cannot approve actions or grant capabilities.
- Guarded mode passes with messages: if the sender is in guarded mode, the receiver enters guarded mode when it reads the message.
- Orchestrated agents talk only to their parent and their own children. Independent agents can also talk to the owner on their own channel.

## Lifecycle and owner control

| Command | Effect |
| :--- | :--- |
| `/agents` | Tree of all agents with status, cost today, last activity |
| `/agent <name>` | Detail: purpose, caps, budget, children, recent tasks |
| `/agent pause <name>` | Pause the agent and all descendants |
| `/agent retire <name>` | Retire; children move to the parent or retire too (owner chooses) |
| `/agent caps <name>` | List and revoke capabilities |
| `/agent budget <name> <usd>` | Change budget (owner only) |

Owner customization without code (00): every agent has `agent.yaml` and `SOUL.md` as plain files, and every change can also be made by chat.

## Self-improvement per agent

Each agent can propose guards, fixers, prompt changes, and skills for itself through the self-improvement loop (08). The same gates apply: falsifiable claim, no regression, owner review. An agent cannot edit another agent's files, except a mother can propose changes for its own children (owner still approves).

## Cost and when to spawn

Multi-agent setups cost more. In S1, the full multi-agent harness cost more than 20x the solo run. P9 shows delegation helps on very long tasks. So:

- Default: do the work in the current agent or an ephemeral subagent (07).
- Create a persistent agent only for **recurring** work with its own purpose (example: a "finance watcher" that runs every day), not for a one-time task.
- Experiment 11 in 08 compares a single agent vs an orchestrated tree on the same multi-step tasks.

## Risks

| Risk | Defense |
| :--- | :--- |
| Runaway creation (agents create agents without end) | Count limit (10), depth limit, carved budgets, owner notice for each new agent, `/agent pause` stops a full subtree |
| Permission escalation | Invariant + code check + owner-only capabilities + no grandparent bypass |
| Injection spreads between agents | Agent trust label, guarded mode passes with messages, requests in guarded mode go to owner |
| Cost runaway | Carved budgets, global daily cap, `/agents` cost view |
| Memory conflicts | Separate namespaces, shared facts never override owner facts |
