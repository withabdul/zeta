# Zeta

Research-based agent harness: personal assistant + coding agent. Runtime: Bun.

Design: [docs/architectures/](docs/architectures/README.md)

## Layout

| Path | Status | Doc |
| :--- | :--- | :--- |
| `packages/core` | Engine interface, Zeta loop, provider interface, tool registry, policy engine, output windowing | 02, 03, 05 |
| `packages/claude-agent` | `AgentSdkEngine`: Claude Agent SDK loop with Zeta policy and tools | 02 |
| `packages/memory` | Placeholder | 04 |
| `packages/gateway` | Placeholder | 06 |
| `packages/scheduler` | Placeholder | 06 |
| `packages/tools` | Placeholder | 02 |
| `packages/runner` | Placeholder (shell runner, no sandbox in v1) | 05 |
| `packages/evals` | Placeholder | 08 |
| `apps/daemon`, `apps/cli` | Placeholder | 01 |

## Commands

```sh
bun install
bun test
bun run typecheck
```
