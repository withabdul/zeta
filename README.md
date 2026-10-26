# Zeta

English · [Bahasa Indonesia](README.id.md)

Evidence-based agent harness: personal assistant + coding agent. Runtime: Bun.

Design: [docs/architectures/](docs/architectures/README.md)

## Motivation

Hermes Agent and OpenClaw are good agents. But no agent shows proof that it can do almost the same tasks with fewer tokens.

Zeta is an attempt to get that proof. It does not make new research. It uses evidence from published research, and our own eval tests each claim on real tasks:

- **Task success is the main metric.** A change must not decrease success.
- **Cost per solved task is the constraint.** A design rule stays only when the eval shows that it keeps success and uses fewer tokens.

Full motivation: [docs/architectures/00-motivation.md](docs/architectures/00-motivation.md)

## Layout

| Path | Status | Doc |
| :--- | :--- | :--- |
| `packages/core` | Engine interface, Zeta loop, provider interface, tool registry, policy engine, output windowing | 02, 03, 05 |
| `packages/claude-agent` | `AgentSdkEngine`: Claude Agent SDK loop with Zeta policy and tools | 02 |
| `packages/memory` | SQLite store (`~/.zeta/memory.db`): facts with one current value per subject, episodes with FTS5, namespaces. Tools `memory_search`, `memory_write`, `memory_replace`, `memory_invalidate`. Memory block (profile + related facts and episodes) per turn. Memory writer (smol model, off by default), suggestions, `USER.md` / `MEMORY.md` views, decay | 04 |
| `packages/gateway` | Placeholder | 06 |
| `packages/scheduler` | Placeholder | 06 |
| `packages/tools` | Glob tool that reads `.gitignore` also outside git repositories | 02 |
| `packages/runner` | Placeholder (shell runner, no sandbox in v1) | 05 |
| `packages/evals` | Placeholder | 08 |
| `apps/cli` | Minimal REPL: `AgentSdkEngine`, live hints for `/` commands and `@` files (`@file` attaches content after a policy check), approvals in the terminal, cost per turn, `/memory` to read and change memory, model roles (default, smol, vision) in `/model` | 02, 04, 05, 06 |
| `apps/daemon` | Placeholder | 01 |

## Commands

```sh
bun install
bun test
bun run typecheck
bun run zeta -- --mode coding-edit   # REPL; options: --mode, --model, --cwd
```

### Global `zeta` command

```sh
cd apps/cli && bun link   # once; adds `zeta` to ~/.bun/bin
zeta --mode coding-edit   # from any directory; uses --cwd = current directory
```

The link points to the source, so changes are live. Remove with `bun unlink` in `apps/cli`.
