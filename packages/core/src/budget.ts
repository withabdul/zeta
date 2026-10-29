import type { Mode, ModelResponse } from "./types";

export interface Limits {
  maxSteps: number;
  maxCostUsd: number;
  maxWallMs: number;
}

const MIN = 60_000;

/** Model calls per turn, the same in all modes. config.json "limits.maxSteps" changes it. */
export const MAX_STEPS = 100;

/** Starting values from 02. The eval (08) tunes them. */
export function limitsFor(mode: Mode, maxSteps = MAX_STEPS): Limits {
  switch (mode) {
    case "coding-discovery":
    case "coding-edit":
      return { maxSteps, maxCostUsd: 2, maxWallMs: 10 * MIN };
    case "background":
      return { maxSteps, maxCostUsd: 2, maxWallMs: 60 * MIN };
    default:
      return { maxSteps, maxCostUsd: 0.5, maxWallMs: 10 * MIN };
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
