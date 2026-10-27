# Zeta Architecture

Zeta is an evidence-based agent harness. It is a personal assistant (channels, schedules, memory, skills) and a coding agent (files, edits, tests). It uses cloud frontier models (Claude, GPT, Gemini) through native tool calling. The language is TypeScript.

## Document index

| File | Scope |
| :--- | :--- |
| [00-motivation.md](00-motivation.md) | Why Zeta exists, success criteria, non-goals |
| [01-overview.md](01-overview.md) | System diagram, processes, components, data flow |
| [02-agent-loop.md](02-agent-loop.md) | Turn loop, provider adapter, tool registry, prompt cache layout |
| [03-context-and-compaction.md](03-context-and-compaction.md) | Context budget, observation windowing, compaction |
| [04-memory.md](04-memory.md) | Memory tiers, retrieval, invalidation, preference binding |
| [05-security.md](05-security.md) | Trust boundaries, guarded mode, permissions, approvals, sandbox |
| [06-gateway-and-proactivity.md](06-gateway-and-proactivity.md) | Channels, sessions, heartbeat, triggers, interrupt policy |
| [07-subagents-and-skills.md](07-subagents-and-skills.md) | Clean-context delegation, coding mode, skills loading |
| [08-evaluation.md](08-evaluation.md) | Eval harness, metrics, traces, how to test research claims |
| [09-agent-lineage.md](09-agent-lineage.md) | Agents that create agents: mother / child, independent / orchestrated, permissions, memory sharing |

## Design principles

Each principle has a source. The source IDs (P1, P2, ...) refer to the [source table](#sources).

1. **Put control logic in code, not in the prompt.** The harness validates, routes, and recovers from errors. The model does not repeat control rules each turn. (P2, P4, P5)
2. **Keep the working context small and clean.** Long agent trajectories and noisy event streams decrease task success, also in frontier models. Self-generated distractors and loops are main causes. (P12, P13, P16. Note: P10 does not support this, see sources.)
3. **Keep the cached prefix stable.** Tools, system prompt, and persona do not change during a session. Dynamic data goes after the cache breakpoint. (Engineering rule, see 02)
4. **Delegate noisy work to clean subagent contexts.** The parent receives only a summary. (P6, P9)
5. **All external content is untrusted.** Web pages, emails, files, and skill files from outside can contain prompt injections. The harness enforces permissions in code. (P17)
6. **Bind preferences to actions, not only to the prompt.** The harness fills tool parameters from stored preferences. (P18 shows the gap between knowing and acting. The fix is our design choice, not a recommendation of P18. Test it in 08.)
7. **Memory must forget.** New facts replace old facts. Old facts are marked invalid, not only appended. (P19)
8. **Measure every claim.** A research claim becomes a design rule only after our own eval confirms it on our tasks. (08)
9. **Each harness component is an assumption about a model weakness.** Each component has an on/off flag. When the model changes, test the components again and remove them one at a time, not all at once. (S1)
10. **Use a separate evaluator for work the model cannot do reliably alone.** Agents praise their own work too much. A separate, tuned evaluator is easier to make skeptical. (S1)

## Changes from the research blueprint

The research blueprint (`D:\withabdul\research\harness-research\architecture-blueprint.md`) targets local models and coding only. Zeta changes these points:

| Blueprint | Zeta | Reason |
| :--- | :--- | :--- |
| XML tool schema + `<tool_call>` text parsing | Native tool calling of each provider | Frontier models are trained on native tool calling. The tool schema is in the cached prefix, so its token cost is small after the first call. The "~45% saving" claim has no source. |
| Dynamic tool masking: change the tool list per phase | Fixed tool list per session. The harness blocks tools that the current mode does not allow. | Changing the tool list invalidates the prompt cache. "Mask, do not remove." |
| `USER.md` in the cached prefix and also editable by `update_user_preference` | Persona in the prefix is frozen per session. Preferences live in the memory store and enter as dynamic context or as tool parameter defaults. | An edit to the prefix invalidates the cache. Also P18: profile text in the prompt is not sufficient. |
| Main context < 5K tokens | Soft budget per turn type (see 03). | A general assistant needs more context than one coding step. |
| Truncate output: keep head only | Keep head + tail, save the full output to a file, return a handle | The model can read more on demand. Errors are often at the tail. |
| No security design | Full design (05) | P17 reports 90–100% success for malicious skill attacks on OpenClaw. |
| No proactivity design | Heartbeat, triggers, interrupt policy (06) | P15 reports a large proactivity gap. |
| No eval | Eval harness (08) | Principle 8. |

## Sources

Check date: 2026-10-25. Method: Haiku subagents read each arXiv abstract page through WebFetch. WebFetch gives a model summary, not the verbatim abstract. Before you quote a number in public, read the abstract or PDF yourself.

Result: all 20 IDs exist and point to the cited paper. No claim is directly contradicted. But many specific numbers and conditions in the research notes are not in the abstracts, and one claim (P10) reverses the paper's meaning.

Status: **ok** = claims match. **partial** = paper is real, some claims are wrong or not found. **wrong** = the cited claim does not match the paper. **weak** = paper is real but gives weak support for how we use it.

| ID | Paper | arXiv | Used for | Status | What the check found |
| :--- | :--- | :--- | :--- | :--- | :--- |
| P1 | Code as Agent Harness (Ning et al.) | 2605.18747 | Layer model | ok | Survey paper. Three layers confirmed. |
| P2 | The Scaffold Effect ... in Coding-Agent Evaluation (Vats, Golev) | 2607.22585 | Harness > model | ok | Up to 40x tokens per solved task, 0–8 pp pass-rate difference. Terminal-Bench Pro subset (50 tasks). "ICML workshop" not on the abs page. |
| P3 | SWE-agent (Yang et al.) | 2405.15793 | Tool interface design | ok | ACI confirmed. Specific viewer/search details are in the paper body, not the abstract. |
| P4 | Grow the Harness, Not the Context (Li et al.) | 2609.26760 | Failure traces become code | partial | 76.0–91.8% fewer LLM calls and 74.4–98.6% lower cost: confirmed. "4B equals 120B": not stated. It keeps 44.7–45.3% success on WebArena-Verified across 4B–120B models. |
| P5 | AutoHarness (Lou et al.) | 2603.03329 | Action validation in code | partial | Flash + harness beats Gemini-2.5-Pro: confirmed (TextArena games). GPT-5.2-High comparison is for the generated code policy, on 16 one-player games only. |
| P6 | SWE-Edit (Zhang et al.) | 2604.26102 | Viewer / editor split | ok | +2.1 pp, −17.9% cost confirmed. Microsoft affiliation not on the page. |
| P7 | MemFlow (Chen et al.) | 2605.03312 | Intent-tier memory budgets | partial | Three tiers and ~2x accuracy confirmed. Routing is done by a Router Agent, not "deterministic". |
| P8 | The Context Fails First (Bousetouane) | 2607.14275 | Context quality as metric | ok | "Independent leading indicator" confirmed. |
| P9 | Recursive Agent Harnesses (Lumer et al.) | 2606.13643 | Subagent delegation | partial | Same backbone (GPT-5): 71.75% → 81.36%. The 89.77% result uses a different backbone (Claude Sonnet 4.5). The research notes mixed the two. |
| P10 | Distractor-Aware Truncation (Arjmandi) | 2608.03297 | Distractors degrade long context | **wrong** | The paper says the monotonic collapse comes from *naive truncation* (signal loss), not from context length with distractors. Do not use it as support for "long context is bad". |
| P11 | Kinetic theory for Transformers ... lost-in-the-middle (Duerinckx et al.) | 2605.09213 | Position effect | weak | U-shaped curve proven only under a smallness condition and i.i.d. uniform tokens. "Regardless of scale" not stated. Theory only. |
| P12 | Haystack Engineering (Li et al.) | 2510.07414 | Self-generated distractors, loops | ok | Gemini 2.5 Pro and GPT-5 show cascading failures from self-generated distractors and trouble stopping. |
| P13 | Long-Context Reasoning in LLM-Based WebAgents (Chung et al.) | 2512.04307 | Long trajectories fail | partial | 25K–150K tokens and "looping, losing the goal" confirmed. "40–50% to under 10%" not in the abstract. |
| P14 | LUCID (Duvvuri et al.) | 2602.10410 | Attention dilution | weak | Architecture paper. States softmax diffuses mass to irrelevant tokens as context grows. No numbers. |
| P15 | π-Bench (Zhang et al.) | 2605.14678 | Proactivity gap | partial | 100 tasks, 5 personas confirmed. Proactivity is hard. OpenClaw framing and "history helps only if noise is removed" not found. |
| P16 | Claw-Anything (Lin et al.) | 2605.26086 | Activity logs as noise | partial | GPT-5.5 34.5% pass@1 confirmed. Noise = irrelevant events and conflicting signals. "Hallucinated prior events" not found. |
| P17 | VeriGrey (Zhang et al.) | 2603.17639 | Prompt injection in assistants | partial | 100% (Kimi-K2.5) and 90% (Opus 4.6) are for malicious skill variants on OpenClaw, not fetched documents. "Unless sandboxes" not found. |
| P18 | Know It, Act on It (Feng et al.) | 2607.29433 | Know vs act gap | partial | 16 systems, 5 memory architectures, 1,000 preferences, large Know–Act gap: confirmed. "Bind preferences to tools" is not in the paper. |
| P19 | From Recall to Forgetting / Memora (Uddin et al.) | 2604.20006 | Memory invalidation | ok | Frequent reuse of invalid memories confirmed. FAMA metric penalizes obsolete memory. |
| P20 | Qwen-Audio-Agent Technical Report (Deng et al.) | 2609.25195 | Foreground / background split | partial | Frontend Agent + Backend Agent in a separate context confirmed. 91.04% vs 72.39% (direct tool use) on a 134-case cockpit benchmark. "Lightweight" not stated. |

### Industry and survey sources

These are not peer-reviewed papers. They give practice-based evidence. Treat their numbers as single-case results.

| ID | Source | Used for | Main points |
| :--- | :--- | :--- | :--- |
| S1 | Anthropic, "Harness design for long-running application development" (P. Rajasekaran, 2026-03-24) — https://www.anthropic.com/research/harness-design-long-running-apps | Planner / evaluator roles, reset vs compaction, removing components | Planner + generator + evaluator, agents talk through files. Self-evaluation is too generous; a separate evaluator needs several tuning rounds. Sonnet 4.5 needed context resets; Opus 4.5 did not. Components removed one at a time when models improved. Solo run 20 min / $9 vs full harness 6 h / $200; evaluator ~$3–4 per round vs $71 for the first build round. Models in the study are older than Claude 5. |
| S2 | Lilian Weng, "Harness Engineering for Self-Improvement" (2026-07-04) — https://lilianweng.github.io/posts/2026-07-04-harness/ | File-based state, self-improvement rules | Keep durable state in files, not in context. Store subagent output as files, logs, status records. Each harness edit is a falsifiable claim; accept only with no regression on held-in and held-out data. Permission and security layers stay outside the self-improvement loop. Reward hacking risk. (About 70% of the post was read verbatim.) |

Papers cited by S2 that are relevant to 08. **Not checked yet.**

| arXiv | Paper | Relevance |
| :--- | :--- | :--- |
| 2510.04618 | ACE (Zhang et al. 2025) | Itemized playbook context, merged with deterministic logic |
| 2604.25850 | AHE (Lin et al. 2026) | Observability; edits as falsifiable claims; verifier is read-only |
| 2606.09498 | Self-Harness (Zhang et al. 2026) | Accept edits only with no regression on held-in and held-out |
| 2603.28052 | Meta-Harness (Lee et al. 2026) | Automatic harness optimization |

## Decisions

Decided by the owner (2026-10-25):

| # | Decision | Value |
| :--- | :--- | :--- |
| D1 | Runtime | **Bun**. Use `bun:sqlite` (bundled SQLite with FTS5, statically linked on Windows — checked in Bun docs via Context7) and `bun test`. |
| D2 | Users | Single owner (00), with an allowlist of other senders |
| D3 | Live agents limit (09) | Max 10 |
| D4 | Actions that always need owner approval | **Deploy**, **read of secret files** (`.env` and similar), and **folder or mass delete** (recursive, wildcard, more than 10 files) (05). No protected-path list, with one exception (2026-10-27): a **change of `~/.zeta/config.json`** needs approval, because it holds the owner and the allowed senders. Agent creation does not need approval; the owner gets a notice. |
| D5 | Owner profile visible to all agents (09) | Yes, read-only |
| D6 | Expiry of capabilities that a parent grants (09) | Default 7 days. A grant can also be lifetime (no expiry). |
| D7 | Max agent depth (09) | 10 |
| D8 | Sandbox | **Not in v1.** Shell runs on the host under the policy engine (05). Add a sandbox later. |
| D9 | Model per role (main, subagent, router, compactor, planner, evaluator) | Decide after the eval baseline (08). Until then (2026-10-27): roles `default` and `smol` exist, and the owner sets their models in the `/model` picker (02). The `vision` role is removed: the default model reads images. |
| D10 | First channels | CLI + Telegram |
| D11 | Engines | Two engines behind one `Engine` interface (02). First: **Claude Agent SDK** (`@zeta/claude-agent`), so the owner can use the Claude subscription. Second: Zeta's own loop over the Messages API. The eval compares them. |

## Open decisions

None for v1. New decisions go here.
