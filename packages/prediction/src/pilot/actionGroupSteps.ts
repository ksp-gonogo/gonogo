import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import {
  type DeclinedCorrection,
  declinedCorrectionOf,
  type PilotEvent,
  type PlanStep,
} from "../types";
import { quantityIn } from "./inputs";
import { CORE_STEPS } from "./stepVocabulary";

/** The step kind that asks for an action group to be fired, at a time or at a reading. */
export const ACTION_GROUP_KIND = CORE_STEPS.actionGroup.id;

/**
 * The readings an Action group step can wait on, each as the Topic field it is
 * read from, the part of the flight the prediction keeps it in, and the unit
 * its limit is held in. A reading outside this table is one the prediction
 * does not produce, so a step cannot be judged on it before flight.
 */
export const ACTION_GROUP_READINGS: Readonly<
  Record<
    string,
    {
      state: keyof Pick<
        PilotState,
        | "altitude"
        | "surfaceSpeed"
        | "verticalSpeed"
        | "orbitalSpeed"
        | "timeToApoapsis"
      >;
      unit: "m" | "m/s" | "s";
    }
  >
> = {
  "vessel.flight.altitudeAsl": { state: "altitude", unit: "m" },
  "vessel.flight.surfaceSpeed": { state: "surfaceSpeed", unit: "m/s" },
  "vessel.flight.verticalSpeed": { state: "verticalSpeed", unit: "m/s" },
  "vessel.flight.orbitalSpeed": { state: "orbitalSpeed", unit: "m/s" },
  "vessel.orbit.timeToAp": { state: "timeToApoapsis", unit: "s" },
};

/** A command that may ask to be answered again at the run's next sample, however long it holds, because the pilot is watching a reading. */
export type WatchingCommand = PilotCommand & { watching?: true };

/** What an Action group step asks, read from the step's inputs. */
export interface ActionGroupSpec {
  /** The 1-based action group to fire. */
  group: number;
  label: string;
  /** What fires it: a time after lift-off, a reading crossing a limit, or, for `"none"`, nothing. */
  when: "none" | "time" | "threshold";
  /** Seconds after lift-off, for `when` "time". Absent where it cannot be read, and the step is then never reached. */
  after?: number;
  /** The Topic field, as `topic.fieldPath`, for `when` "threshold". */
  reading?: string;
  op: ">=" | "<=";
  /** The limit, in the unit {@link ACTION_GROUP_READINGS} gives for `reading`. */
  limit?: number;
  /** Seconds the condition must hold before it fires. */
  sustain: number;
  /** Where a threshold is judged: at the craft, or as the command centre receives it. */
  vantage: "scet" | "command";
}

const finite = (v: number | undefined): number | undefined =>
  v !== undefined && Number.isFinite(v) ? v : undefined;

/** The Action group step's request, or `undefined` for a step of another kind. */
export function actionGroupOf(step: PlanStep): ActionGroupSpec | undefined {
  if (step.kind !== ACTION_GROUP_KIND) return undefined;
  const v = step.inputs;
  const when =
    v.when === "time" || v.when === "threshold" ? v.when : ("none" as const);
  const reading = typeof v.reading === "string" ? v.reading : undefined;
  const limitUnit =
    (reading === undefined
      ? undefined
      : ACTION_GROUP_READINGS[reading]?.unit) ?? "m";
  const after = finite(quantityIn(v.after, "s"));
  const limit = finite(quantityIn(v.limit, limitUnit));
  return {
    group: Math.max(
      1,
      Math.round(
        finite(typeof v.group === "number" ? v.group : undefined) ?? 1,
      ),
    ),
    label: typeof v.label === "string" ? v.label : "",
    when,
    ...(after !== undefined ? { after } : {}),
    ...(reading !== undefined ? { reading } : {}),
    op: v.op === "<=" ? "<=" : ">=",
    ...(limit !== undefined ? { limit } : {}),
    sustain: Math.max(0, finite(quantityIn(v.sustain, "s")) ?? 0),
    vantage: v.vantage === "command" ? "command" : "scet",
  };
}

/**
 * The plan's Action group steps taken out of what `pilot` flies, and flown
 * here: each step is reached, and fires its group, the first moment its
 * condition holds after the step before it is reached. A condition already
 * true by then fires at once. A step with no condition has nothing to fire it,
 * so no run covers or reaches it. A step carries on: nothing waits for it, and
 * the steps after it are reached by the flight as they would be without it.
 */
export function withActionGroupSteps(pilot: Pilot): Pilot {
  return {
    ...pilot,
    begin(plan, hand, flying, settings, link) {
      /* The wrapper's reads copy the inner run's maps on every tick, so a plan with no such step does not pay for them. */
      if (!plan.some((s) => s.kind === ACTION_GROUP_KIND))
        return pilot.begin(plan, hand, flying, settings, link);
      const flown = plan.filter((s) => s.kind !== ACTION_GROUP_KIND);
      return new Fires(
        pilot.begin(flown, hand, flying, settings, link),
        plan as readonly PlanStep[],
      );
    },
  };
}

class Fires implements PilotRun {
  private readonly at = new Map<string, number>();
  private readonly own: PilotEvent[] = [];
  /** When each threshold step's condition began to hold, while it does. */
  private readonly holding = new Map<string, number>();
  private started: number | undefined;

  constructor(
    private readonly inner: PilotRun,
    private readonly plan: readonly PlanStep[],
  ) {}

  get covers(): ReadonlySet<string> {
    return new Set([
      ...this.inner.covers,
      ...this.plan
        .filter((s) => {
          const spec = actionGroupOf(s);
          return spec !== undefined && spec.when !== "none";
        })
        .map((s) => s.id),
    ]);
  }

  get reached(): ReadonlyMap<string, number> {
    return new Map([...this.inner.reached, ...this.at]);
  }

  get events(): readonly PilotEvent[] {
    if (this.own.length === 0) return this.inner.events;
    return [...this.inner.events, ...this.own].sort((a, b) => a.t - b.t);
  }

  get finished(): boolean {
    return this.inner.finished;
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

  /** When the step before the step at `index`, not counting Action group steps, was reached. */
  private anchor(index: number): number | undefined {
    let j = index - 1;
    while (j >= 0 && this.plan[j].kind === ACTION_GROUP_KIND) j -= 1;
    return j < 0 ? this.started : this.inner.reached.get(this.plan[j].id);
  }

  /** The groups whose steps are reached at this moment. */
  private settle(s: PilotState): number[] {
    this.started ??= s.t;
    const fired: number[] = [];
    for (const [index, step] of this.plan.entries()) {
      if (step.kind !== ACTION_GROUP_KIND || this.at.has(step.id)) continue;
      const spec = actionGroupOf(step);
      const from = this.anchor(index);
      if (!spec || from === undefined) continue;
      if (!this.holds(step.id, spec, s)) continue;
      this.at.set(step.id, s.t);
      fired.push(spec.group);
      this.own.push({
        t: s.t,
        kind: "action",
        text: spec.label === "" ? `Action group ${spec.group}` : spec.label,
      });
    }
    return fired;
  }

  private holds(id: string, spec: ActionGroupSpec, s: PilotState): boolean {
    if (spec.when === "none") return false;
    if (spec.when === "time")
      return spec.after !== undefined && s.t >= spec.after;
    const key =
      spec.reading === undefined
        ? undefined
        : ACTION_GROUP_READINGS[spec.reading]?.state;
    const reading = key === undefined ? undefined : s[key];
    if (reading === undefined || spec.limit === undefined) return false;
    const now =
      spec.op === ">=" ? reading >= spec.limit : reading <= spec.limit;
    if (!now) {
      this.holding.delete(id);
      return false;
    }
    const since = this.holding.get(id) ?? s.t;
    this.holding.set(id, since);
    return s.t - since >= spec.sustain;
  }

  /** Seconds from `s` to the next time a reached step is due, or `undefined` when none is waiting on a time. */
  private nextDue(s: PilotState): number | undefined {
    let next: number | undefined;
    for (const [index, step] of this.plan.entries()) {
      const spec = actionGroupOf(step);
      if (spec?.when !== "time" || spec.after === undefined) continue;
      if (this.at.has(step.id) || this.anchor(index) === undefined) continue;
      const due = spec.after - s.t;
      if (due > 0 && (next === undefined || due < next)) next = due;
    }
    return next;
  }

  /** Whether a reached step is waiting for a reading to meet its limit. */
  private watching(): boolean {
    return this.plan.some((step, index) => {
      const spec = actionGroupOf(step);
      return (
        spec?.when === "threshold" &&
        spec.reading !== undefined &&
        ACTION_GROUP_READINGS[spec.reading] !== undefined &&
        spec.limit !== undefined &&
        !this.at.has(step.id) &&
        this.anchor(index) !== undefined
      );
    });
  }

  step(state: PilotState) {
    const before = this.settle(state);
    const command = this.inner.step(state);
    const add = (c: PilotCommand): WatchingCommand => {
      const after = this.settle(state);
      const groups = [...before, ...after];
      /* A hold that runs past a due time is cut short there, so the pilot is asked at it. */
      const due = this.nextDue(state);
      const held: WatchingCommand = {
        ...c,
        ...(due !== undefined && (c.holdFor ?? 0) > due
          ? { holdFor: due }
          : {}),
        ...(this.watching() ? { watching: true as const } : {}),
      };
      return groups.length === 0
        ? held
        : { ...held, actionGroups: [...(c.actionGroups ?? []), ...groups] };
    };
    return command instanceof Promise ? command.then(add) : add(command);
  }
}
