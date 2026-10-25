import type { Mode, ModelResponse } from "./types";

export interface Limits {
  maxSteps: number;
  maxCostUsd: number;
  maxWallMs: number;
}

const MIN = 60_000;

/** Starting values from 02. The eval (08) tunes them. */
export function limitsFor(mode: Mode): Limits {
  switch (mode) {
    case "coding-discovery":
    case "coding-edit":
      return { maxSteps: 40, maxCostUsd: 2, maxWallMs: 10 * MIN };
    case "background":
      return { maxSteps: 40, maxCostUsd: 2, maxWallMs: 60 * MIN };
    default:
      return { maxSteps: 12, maxCostUsd: 0.5, maxWallMs: 10 * MIN };
  }
}

export class Budget {
  steps = 0;
  costUsd = 0;
  private readonly startedAt = Date.now();

  constructor(readonly limits: Limits) {}

  charge(res: ModelResponse): void {
    this.steps++;
    this.costUsd += res.costUsd;
  }

  exhausted(): string | undefined {
    if (this.steps >= this.limits.maxSteps) return "max_steps";
    if (this.costUsd >= this.limits.maxCostUsd) return "max_cost";
    if (Date.now() - this.startedAt >= this.limits.maxWallMs) return "max_wall_time";
    return undefined;
  }
}
