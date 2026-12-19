import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import {
  type DeclinedCorrection,
  declinedCorrectionOf,
  type PilotEvent,
  type PlanStep,
  type TransferBurn,
  transferBurnOf,
} from "../types";
import {
  activeSince,
  type CatchesUp,
  caughtUp,
  handedInward,
  wrapped,
} from "./stepChain";
import { CORE_STEPS } from "./stepVocabulary";

/** Plan steps that take no flying: picking a target, and settling the propellant, which the models fly. They are reached the moment the step before them is. */
export const INSTANT_STEPS: ReadonlySet<string> = new Set([
  CORE_STEPS.target.id,
  CORE_STEPS.settle.id,
]);

class Instant implements PilotRun, CatchesUp {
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

  /* Not finished until it has been asked once, nor while an instant step whose step before it is reached has yet to be reached itself. A step after one the run never reaches is left. */
  get finished(): boolean {
    return (
      this.inner.finished &&
      this.plan.every(
        (s, i) =>
          !INSTANT_STEPS.has(s.kind) ||
          this.at.has(s.id) ||
          (this.started !== undefined && this.anchor(i) === undefined),
      )
    );
  }

  /** When the step at `index` became active: when the step before it in the whole plan was reached, or the run's start for the plan's first. */
  private anchor(index: number): number | undefined {
    return activeSince(this, this.plan, this.plan[index].id, this.started);
  }

  get error(): string | undefined {
    return this.inner.error;
  }

  get cannotFollow(): string | undefined {
    return this.inner.cannotFollow;
  }

  get notPredicted(): string | undefined {
    return this.inner.notPredicted;
  }

  close(): void {
    this.inner.close?.();
  }

  get declinedCorrection(): DeclinedCorrection | undefined {
    return declinedCorrectionOf(this.inner);
  }

  get transferBurn(): TransferBurn | undefined {
    return transferBurnOf(this.inner);
  }

  /* Each instant step is reached when the step before it is, or when this run is first asked if nothing comes before it. */
  private settle(t: number): void {
    this.started ??= t;
    for (const [i, step] of this.plan.entries()) {
      if (!INSTANT_STEPS.has(step.kind) || this.at.has(step.id)) continue;
      const before = this.anchor(i);
      if (before !== undefined) this.at.set(step.id, before);
    }
  }

  catchUp(state: PilotState, c: PilotCommand): PilotCommand {
    this.settle(state.t);
    return c;
  }

  step(state: PilotState) {
    this.settle(state.t);
    const command = this.inner.step(state);
    const add = (c: PilotCommand): PilotCommand =>
      caughtUp(this, state, this.catchUp(state, c));
    return command instanceof Promise ? command.then(add) : add(command);
  }
}

/** `pilot` with the plan's instant steps taken out of what it flies, and reached in their place. */
export function withInstantSteps(pilot: Pilot): Pilot {
  return {
    ...pilot,
    begin(plan, hand, flying, settings, link) {
      const flown = handedInward(
        plan,
        plan.filter((s) => !INSTANT_STEPS.has(s.kind)),
      );
      const inner = pilot.begin(flown, hand, flying, settings, link);
      return wrapped(inner, new Instant(inner, plan as readonly PlanStep[]));
    },
  };
}
