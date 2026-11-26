import type { Pilot, PilotRun, PilotState } from "../providers";
import {
  type DeclinedCorrection,
  declinedCorrectionOf,
  type PilotEvent,
  type PlanStep,
} from "../types";
import { CORE_STEPS } from "./stepVocabulary";

/** Plan steps that take no flying: picking a target, and settling the propellant, which the models fly. They are reached the moment the step before them is. */
export const INSTANT_STEPS: ReadonlySet<string> = new Set([
  CORE_STEPS.target.id,
  CORE_STEPS.settle.id,
]);

class Instant implements PilotRun {
  private readonly at = new Map<string, number>();
  private started: number | undefined;

  constructor(
    private readonly inner: PilotRun,
    private readonly plan: readonly PlanStep[],
  ) {}

  get covers(): ReadonlySet<string> {
    return new Set([
      ...this.inner.covers,
      ...this.plan.filter((s) => INSTANT_STEPS.has(s.kind)).map((s) => s.id),
    ]);
  }

  get reached(): ReadonlyMap<string, number> {
    return new Map([...this.inner.reached, ...this.at]);
  }

  get events(): readonly PilotEvent[] {
    return this.inner.events;
  }

  /* Not finished until its instant steps are reached, so a schedule asks it at least once to reach them. */
  get finished(): boolean {
    return (
      this.inner.finished &&
      this.plan.every((s) => !INSTANT_STEPS.has(s.kind) || this.at.has(s.id))
    );
  }

  get error(): string | undefined {
    return this.inner.error;
  }

  get cannotFollow(): string | undefined {
    return this.inner.cannotFollow;
  }

  get declinedCorrection(): DeclinedCorrection | undefined {
    return declinedCorrectionOf(this.inner);
  }

  /* Each instant step is reached when the step before it is, or when this run is first asked if nothing comes before it. */
  private settle(t: number): void {
    this.started ??= t;
    for (const [i, step] of this.plan.entries()) {
      if (!INSTANT_STEPS.has(step.kind) || this.at.has(step.id)) continue;
      const before =
        i === 0
          ? this.started
          : (this.inner.reached.get(this.plan[i - 1].id) ??
            this.at.get(this.plan[i - 1].id));
      if (before !== undefined) this.at.set(step.id, before);
    }
  }

  step(state: PilotState) {
    this.settle(state.t);
    const command = this.inner.step(state);
    if (command instanceof Promise)
      return command.then((c) => {
        this.settle(state.t);
        return c;
      });
    this.settle(state.t);
    return command;
  }
}

/** `pilot` with the plan's instant steps taken out of what it flies, and reached in their place. */
export function withInstantSteps(pilot: Pilot): Pilot {
  return {
    ...pilot,
    begin(plan, hand, flying, settings, link) {
      const flown = plan.filter((s) => !INSTANT_STEPS.has(s.kind));
      return new Instant(
        pilot.begin(flown, hand, flying, settings, link),
        plan as readonly PlanStep[],
      );
    },
  };
}
