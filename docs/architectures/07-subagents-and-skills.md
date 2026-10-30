# 07 — Subagents, Coding Mode, Skills

## Subagents (clean context delegation)

This section is about **ephemeral** subagents (one task, then discarded). For **persistent** agents with their own identity, memory, and schedule, see 09.

A subagent is a child agent loop with its own empty context. The parent gives a task and receives only a short result. All intermediate tool output stays in the child and is discarded. (P6, P9)

```ts
spawn_subagent({
  role: "explorer" | "editor" | "researcher" | "reader" | "custom",
  task: string,                 // complete brief: goal, known facts, scope
  returnSchema?: JsonSchema,    // structured result
  budget?: { steps, tokens, cost },
  background?: boolean,
})
```

Rules:

- The child gets no persona, no profile, no history of the parent. Only the system core, the role prompt, and the task. (Blueprint strategy 5)
- The child has a fixed tool set per role, chosen at spawn. The policy engine applies the same rules, plus the role limit.
- The child inherits guarded mode from the parent. If the child reads untrusted content, its result puts the parent in guarded mode.
- Result limit: default 400 tokens, or the `returnSchema`.
- Depth limit: 2 (a child can spawn one more level). Total concurrent children: 4.

### Roles

| Role | Tools | Returns |
| :--- | :--- | :--- |
| explorer | read_file, list_dir, search | Relevant paths + line ranges + short notes |
| editor | read_file, edit_file, run_shell (tests) | Diff summary + test result |
| researcher | web_search, web_fetch, read_output | Answer + sources |
| reader | none (quarantined reader, 05) | Structured fields only |
| planner | read tools, memory_search | Spec: goal, scope, acceptance criteria. No low-level technical detail. |
| evaluator | read tools, run_shell (tests), browser test tool | Pass / fail per criterion + specific defects |

### Planner

For a large or vague request, the main agent spawns `planner` first. The planner expands a short request into a spec with scope and acceptance criteria. It does not decide low-level technical detail, because errors in the spec move into all later work. (S1: without a planner, the generator made the scope too small.)

### Evaluator

Agents rate their own work too high. A separate evaluator is easier to make skeptical. (S1)

- The evaluator receives the contract (below), the result, and access to test it (tests, live app, browser). It does not receive the generator's reasoning.
- Each criterion has a hard threshold. One criterion below the threshold = fail.
- The evaluator returns specific defects (file, line, steps to reproduce), not general comments.
- Calibration: keep few-shot examples with scores. Tune the evaluator prompt when its verdict differs from the owner's verdict. Record these cases in the eval suite.
- Use the evaluator only when the task is beyond what the model does reliably alone. It is a component with an on/off flag (principle 9).

## Coding mode

Coding mode uses the same loop with coding tools and modes.

- `coding-discovery`: read and search only. Default for a new coding session.
- `coding-edit`: edit and test tools allowed. The harness switches mode when the model calls `begin_edit(contract)`. The contract has two parts: what the agent will change, and how to verify success (criteria the evaluator can test). The contract goes to the trace, to the evaluator, and, if the policy needs it, to the owner. (S1: "sprint contract")
- Guard: `edit_file` on a file not read in this session is blocked with "read the target range first". (P5, P4)
- Viewer / editor split (P6): for large changes, the main agent spawns `explorer` to find code and `editor` to apply a plan. The main context holds only plans and results.
- Tests: after an edit, the harness can run the configured test command automatically and return a windowed result.

## Skills

A skill is a folder with a `SKILL.md` (front matter + instructions) and optional scripts or reference files. This format is compatible with the common agent-skill folder format.

### Progressive disclosure

| Level | When loaded | Cost |
| :--- | :--- | :--- |
| 1. Index: name + one-line description | Session start, in cached prefix | ~20 tokens per skill |
| 2. Body: `SKILL.md` | Model calls `load_skill(name)` | Body size |
| 3. Files: references, scripts | Skill body tells the model to read or run them | On demand |

The skills index is frozen per session (cache rule, 02).

Implementation status (2026-10-30, `packages/skills`): levels 1 to 3. Owner decisions:

- Folders: `~/.zeta/skills` and `<cwd>/.zeta/skills`. A project skill hides a global skill with the same name.
- One `load_skill` tool for both engines (also the Agent SDK, not its own skills), under the Zeta policy engine. Owner sessions only.
- All skills have trust `owner` for now, also project skills. The trust split for third-party skills (05) comes with an install command.

### Skill learning (procedural memory)

After a successful task that took many steps, the memory writer can propose a new skill:

1. Draft `SKILL.md` from the trace (steps that worked, pitfalls).
2. Save it as `draft`. Drafts are not in the index.
3. The owner reviews and approves. Then the skill joins the index at the next session.

Skill drafts made from sessions in guarded mode are marked and need a careful review (05).
