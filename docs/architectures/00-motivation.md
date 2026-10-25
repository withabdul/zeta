# 00 — Motivation

## Why Zeta

The owner uses existing agent harnesses (OpenClaw, Hermes Agent, and similar). Three problems make them a poor fit:

1. **They use too many tokens.** Cost per task is high for the result.
2. **They use too much RAM and CPU.** The agent must run all day on a personal machine without a large resource cost.
3. **Customization is difficult without technical skill.** Changes to behavior, persona, tools, or schedules need code or complex config.

## Who it is for

One user: the owner. Zeta is a personal tool, not a product. There is no multi-tenant support and no public release plan.

## What success looks like

Zeta is an assistant that:

1. **Improves over time.** It learns from its own traces and from owner feedback (skills, guards, preferences — see 04, 07, 08).
2. **Can be an orchestrator.** It splits work and gives it to other agents.
3. **Can create other agents.** A Zeta agent can create a new agent. The new agent can have the same role ("parent": it can also create agents and orchestrate) or a "child" role (it does a task and reports back).
4. **Supports both independent and orchestrated agents.** An agent can run alone with its own goals and schedule, or it can work under a parent orchestrator.

## Why research-based

To get **better results while the cost stays controlled.** Research gives hypotheses. Our eval (08) confirms or rejects them on our own tasks.

Consequence for metrics: **task success is the main metric. Cost per solved task is a constraint**, not the main target. A change that improves success must not increase cost per solved task above the budget. A change that only decreases cost must not decrease success.

## Requirements from this motivation

| Need | Requirement | Where |
| :--- | :--- | :--- |
| Low token use | Cached stable prefix, observation windowing, compaction, subagent delegation | 02, 03, 07 |
| Low RAM / CPU | Daemon idle RAM < 500 MB (owner target), near 0% CPU at idle. No heavy always-on dependencies. Cheap heartbeat (most heartbeats make no model call). | 01, 06 |
| Easy customization | Owner changes persona, preferences, schedules, policy rules, and skills through chat commands and plain files. No code change for normal customization. | 04, 05, 06, 07 |
| Self-improvement | Trace-driven guards, skill learning, no-regression gate, owner approval | 02, 07, 08 |
| Orchestration and agent creation | Agents that create agents, with mother and child roles, limits, and permission inheritance | 07, 09 |
| Quality with cost control | Success as main metric, cost per solved task as constraint | 08 |

## Non-goals

- Zeta does not act as a psychologist, doctor, or lawyer. It does not give medical, psychological, or legal advice as a professional would.
- No multi-user or public product (see "Who it is for").
- No local model support in the first version (see 01).
