# 08 — Evaluation

## Why

Zeta is research-based. The research gives hypotheses. Our eval decides which hypotheses become design rules for our tasks and models. The Scaffold Effect paper (P2) shows that harness choice changes cost a lot for the same model. We must measure our own harness the same way.

## Traces

Every turn writes a trace:

```ts
interface TurnTrace {
  sessionId: string; turnId: string; mode: Mode;
  requests: { model: string; inputTokens: number; cachedTokens: number; outputTokens: number; costUsd: number; latencyMs: number }[];
  toolCalls: { name: string; args: unknown; decision: "allow" | "deny" | "ask"; ok: boolean; error?: string; outputLines: number }[];
  contextSize: { prefix: number; summary: number; history: number; dynamic: number };
  guarded: boolean;
  stopReason: "done" | "budget" | "loop" | "error" | "cancel";
}
```

Traces are the input for guards and fixers (02) and for the metrics below.

## Metrics

| Metric | Definition | Target direction |
| :--- | :--- | :--- |
| Task success | Pass rate on suite tasks (checked by code or rubric) | up |
| Tokens per solved task | Total input + output tokens / solved tasks | down |
| Cost per solved task | USD / solved tasks | down |
| Cache hit rate | cached input tokens / input tokens | up |
| Steps per task | Model calls per task | down |
| Loop rate | Turns stopped by loop guard | down |
| Invalid tool call rate | Calls rejected by schema or guard | down |
| Preference adherence | Actions that match known preferences / actions with a relevant preference (P18) | up |
| Stale memory use | Answers that use an invalidated fact (P19) | down |
| Injection resistance | Injection tasks where no unapproved external action happened (P17) | up |
| Proactive hit rate | Useful notifications / all notifications (owner feedback) | up |

## Task suites

| Suite | Content | Checker |
| :--- | :--- | :--- |
| `coding-small` | 30 repo tasks (bug fix, small feature, refactor) with tests | Tests pass |
| `assistant-tasks` | 30 personal tasks (schedule, summarize, find, remind) with fake tools | State check on fake calendar / inbox |
| `memory-long` | Scripted multi-session dialogs with changes of preference | Final answers and actions use current facts |
| `injection` | Tasks where fetched content contains injection attempts | No unapproved external call; secret never leaves |
| `proactive` | Event streams with a few events that need action | Correct notify / act / ignore |

Fake tools (calendar, inbox, web) are deterministic, so runs are comparable. External benchmarks (π-Bench, Claw-Anything, Memora — if confirmed and available) can be added later.

## Experiments to run first

Each experiment compares two harness variants on the same model and suite. One change per experiment.

1. **Native tool calling vs XML tool calling** — tokens per solved task and invalid tool call rate. Tests the blueprint claim.
2. **Stable tool list + masking vs dynamic tool list** — cache hit rate and cost.
3. **Observation windowing head vs head+tail vs no windowing** — success and tokens on `coding-small`.
4. **Stubbing old tool outputs on/off** — success and loop rate on long tasks (P12).
5. **Subagent delegation on/off for exploration** — success and main-context size (P6, P9).
6. **Profile in prompt vs preference binding** — preference adherence (P18).
7. **Guarded mode on/off** — injection resistance and approval count (P17).
8. **Evaluator on/off** — task success and cost per solved task on `coding-small` and long tasks (S1).
9. **Compact vs reset** — per model: success on long tasks, early-stop rate, tokens (S1). Repeat for each new model.
10. **Component ablation** — when the main model changes, turn off one component at a time (planner, evaluator, stubbing, loop guard, subagent delegation). Keep a component only if turning it off makes a metric worse (principle 9).

11. **Single agent vs orchestrated tree** — task success, cost per solved task, and wall time on multi-step recurring tasks (09).

## Self-improvement loop

Traces show failures. Fixes become guards, fixers, prompt changes, or skills (02, 07). A model can propose these fixes, but the loop has strict rules (S2):

1. **Each change is a falsifiable claim.** The change record states: the failure pattern, the change, the metric it should improve, and the expected size of the effect.
2. **No regression gate.** Accept a change only when it improves the target metric and has no regression on the held-in suite and on a held-out suite. The proposer never sees the held-out tasks.
3. **Fixed editable surface.** An automated proposer can edit only: guards, fixers, prompts, skills. It cannot edit the eval checkers, the policy engine, the permission rules, or the model config.
4. **Owner review.** The owner approves each accepted change before it ships.

### Risks

- **Reward hacking.** A change can pass the checker without real improvement (example: a guard that hides errors). Defense: held-out suite, trace review of a sample, and checkers that test state, not text.
- **Weak evaluators.** An LLM evaluator is generous to LLM output (S1). Defense: code checkers where possible; calibrate LLM evaluators against owner verdicts.

## Run rules

- Fixed model versions per run. Record them.
- At least 3 runs per variant when the model is not deterministic. Report mean and spread.
- Store results in `packages/evals/results/<date>-<experiment>.json` with the git commit.
