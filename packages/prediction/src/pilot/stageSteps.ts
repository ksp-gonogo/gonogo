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
  type AlongsideState,
  abandonedAlongside,
  type StandingOff,
} from "./handOver";
import {
  activeSince,
  type CatchesUp,
  caughtUp,
  handedInward,
  wrapped,
} from "./stepChain";
import { CORE_STEPS } from "./stepVocabulary";

/** The step kind that fires the craft's next stage at the moment the plan reaches it. */
export const STAGE_KIND = CORE_STEPS.stage.id;

/**
 * The plan's Stage steps taken out of what `pilot` flies, and flown here: each
 * is reached, and fires the next stage, the first moment it is the active step
 * (the step before it, of any kind, has been reached, or the run has started
 * for a plan that opens with one), whatever a pilot flying alongside holds.
 * Once nobody is to fly the craft it fires nothing. The flight carries on: the
 * steps after it are flown as they would be without it.
 */
export function withStageSteps(pilot: Pilot): Pilot {
  return {
    ...pilot,
    begin(plan, hand, flying, settings, link) {
      /* The wrapper's reads copy the inner run's maps on every tick, so a plan with no such step does not pay for them. */
      if (!plan.some((s) => s.kind === STAGE_KIND))
        return pilot.begin(plan, hand, flying, settings, link);
      const flown = handedInward(
        plan,
        plan.filter((s) => s.kind !== STAGE_KIND),
      );
      const inner = pilot.begin(flown, hand, flying, settings, link);
      return wrapped(inner, new Stages(inner, plan as readonly PlanStep[]));
    },
  };
}

class Stages implements PilotRun, CatchesUp {
  private readonly at = new Map<string, number>();
  private readonly own: PilotEvent[] = [];
  private readonly left = new Set<string>();
  private started: number | undefined;

  constructor(
    private readonly inner: PilotRun,
    private readonly plan: readonly PlanStep[],
  ) {}

  get covers(): ReadonlySet<string> {
    return new Set([
      ...this.inner.covers,
      ...this.plan.filter((s) => s.kind === STAGE_KIND).map((s) => s.id),
    ]);
  }

  get reached(): ReadonlyMap<string, number> {
    return new Map([...this.inner.reached, ...this.at]);
  }

  get events(): readonly PilotEvent[] {
    if (this.own.length === 0) return this.inner.events;
    return [...this.inner.events, ...this.own].sort((a, b) => a.t - b.t);
  }

  /* Not finished until it has been asked once, nor while a Stage step whose step before it is reached has yet to fire. */
  get finished(): boolean {
    return (
      this.inner.finished &&
      this.plan.every(
        (s, i) =>
          s.kind !== STAGE_KIND ||
          this.at.has(s.id) ||
          (this.started !== undefined && this.anchor(i) === undefined),
      )
    );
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

  /** When the step at `index` became active: when the step before it in the whole plan was reached, or the run's start for the plan's first. */
  private anchor(index: number): number | undefined {
    return activeSince(this, this.plan, this.plan[index].id, this.started);
  }

  /** How many Stage steps are reached at this moment, each of which fires one stage. */
  private settle(s: PilotState): number {
    this.started ??= s.t;
    /* Firing a stage needs neither the throttle nor the steering, so a pilot alongside that holds one does not hold a Stage step back. */
    if (abandonedAlongside(s)) {
      for (const [index, step] of this.plan.entries()) {
        if (step.kind !== STAGE_KIND || this.at.has(step.id)) continue;
        if (this.left.has(step.id) || this.anchor(index) === undefined)
          continue;
        this.left.add(step.id);
        this.own.push({
          t: s.t,
          kind: "note",
          tone: "caution",
          text: `Controls held by ${(s as AlongsideState).alongsideSource ?? "a script"}`,
          step: step.id,
        });
      }
      return 0;
    }
    let fired = 0;
    for (const [index, step] of this.plan.entries()) {
      if (step.kind !== STAGE_KIND || this.at.has(step.id)) continue;
      if (this.anchor(index) === undefined) continue;
      this.at.set(step.id, s.t);
      fired += 1;
      this.own.push({ t: s.t, kind: "stage", text: "Stage", step: step.id });
    }
    return fired;
  }

  catchUp(state: PilotState, c: PilotCommand): PilotCommand {
    const fired = withStages(c, this.settle(state));
    const held =
      abandonedAlongside(state) &&
      this.plan.some(
        (s, i) =>
          s.kind === STAGE_KIND &&
          !this.at.has(s.id) &&
          this.anchor(i) !== undefined,
      );
    if (!held) return fired;
    const standing: StandingOff = { ...fired, standsOff: true };
    return standing;
  }

  step(state: PilotState) {
    const before = this.settle(state);
    const command = this.inner.step(state);
    const add = (c: PilotCommand): PilotCommand =>
      caughtUp(this, state, this.catchUp(state, withStages(c, before)));
    return command instanceof Promise ? command.then(add) : add(command);
  }
}

/** `c` firing `fired` more stages. */
function withStages(c: PilotCommand, fired: number): PilotCommand {
  return fired === 0 ? c : { ...c, stage: (c.stage ?? 0) + fired };
}
