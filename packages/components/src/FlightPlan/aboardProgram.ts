import {
  ACTION_GROUP_KIND,
  ACTION_GROUP_READINGS,
  actionGroupOf,
  CORE_STEPS,
  timedHold,
  waitUntil,
} from "@ksp-gonogo/core";
import {
  hydrate,
  isValue,
  KspParameterState,
  type PlanUploadStep,
  ScetAlarmActionKind,
  type ScetAlarmCondition,
  ScetAlarmConditionKind,
  ScetAlarmThresholdOp,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { quantityOf, textOf } from "./inputs";
import { MANUAL_KIND } from "./manualStep";
import type { FlightPlan, PlanStep } from "./plan";
import { stepKind } from "./stepKinds";

/** How the craft tells a step has ended, judged aboard on its own clock once the step is active. */
export type AboardEnd =
  /** At once: the step takes no flying. */
  | { kind: "now" }
  /** A number of seconds after the step became active. */
  | { kind: "delay"; seconds: number }
  /** A game time, in UT seconds. */
  | { kind: "at"; ut: number }
  /** The instant a Topic field names, followed as it moves, such as the next apoapsis. */
  | { kind: "instant"; topic: string; field: string }
  /** A reading crossing a limit, in the unit the field is published in. */
  | {
      kind: "reading";
      topic: string;
      field: string;
      op: ">=" | "<=" | "==" | "!=";
      value: number;
      sustain: number;
    };

/** A step's aboard end, or why the craft cannot tell it has ended. */
export type StepAboard = { end: AboardEnd } | { blind: string };

/** What the derivation needs from outside the plan. */
export interface AboardContext {
  /** The index the game gives a body, by its name, or `undefined` for one it does not know. */
  indexOfBody: (name: string) => number | undefined;
}

const reading = (
  topic: string,
  field: string,
  op: ">=" | "<=" | "==" | "!=",
  value: number,
  sustain = 0,
): StepAboard => ({
  end: { kind: "reading", topic, field, op, value, sustain },
});

/** The share of a Reach orbit step's periapsis the prediction counts as reached. */
const ORBIT_REACHED_SHARE = 0.95;

/** The game's situation for Landed and Splashed, the two below PreLaunch. */
const SPLASHED = 1;

/** Seconds the craft must read Landed or Splashed before a Land step has ended. */
const LANDED_HOLD_SECONDS = 1;

/** A height input in metres, or the kind's own default where the step leaves it out, as the prediction reads it. */
function metres(
  step: PlanStep,
  key: string,
  defaults: Readonly<Record<string, unknown>>,
): number | undefined {
  const own = quantityOf(step, key);
  if (own) return own.in("m").valueOf();
  const fallback = defaults[key];
  return isValue(fallback) ? hydrate(fallback).in("m").valueOf() : undefined;
}

/**
 * How the craft tells the step at `index` of `steps` has ended, from the
 * step's own inputs. A step whose end only the prediction knows, or only the
 * ground sees, is blind, with the reason the operator reads.
 */
export function aboardEndOf(
  steps: readonly PlanStep[],
  index: number,
  ctx: AboardContext,
): StepAboard {
  const step = steps[index];
  const n = index + 1;
  const notFlown = { blind: `Step ${n} is not reached in the prediction` };
  /* A step that only reminds the operator to switch a device sends the craft nothing, so it is over at once. */
  if (stepKind(step.kind)?.setsDevice) return { end: { kind: "now" } };
  switch (step.kind) {
    case "target":
    case "settle-propellant":
      return { end: { kind: "now" } };
    case CORE_STEPS.stage.id:
      return {
        blind: `Step ${n} fires the next stage, which the craft does not do by itself`,
      };
    case "launch": {
      const clear = metres(step, "clearAltitude", CORE_STEPS.launch.inputs);
      return clear === undefined
        ? notFlown
        : reading("vessel.flight", "altitudeAsl", ">=", clear);
    }
    case "take-off": {
      const until = metres(step, "until", CORE_STEPS.takeOff.inputs);
      return until === undefined
        ? notFlown
        : reading("vessel.flight", "altitudeTerrain", ">=", until);
    }
    case "reach-orbit": {
      const pe = quantityOf(step, "periapsis")?.in("m").valueOf();
      return pe === undefined
        ? notFlown
        : reading("vessel.orbit", "periapsis", ">=", ORBIT_REACHED_SHARE * pe);
    }
    case "transfer": {
      const to = textOf(step, "to");
      const body = to === undefined ? undefined : ctx.indexOfBody(to);
      return body === undefined
        ? notFlown
        : reading("vessel.orbit", "referenceBodyIndex", "==", body);
    }
    case "land":
      return reading(
        "vessel.identity",
        "situation",
        "<=",
        SPLASHED,
        LANDED_HOLD_SECONDS,
      );
    case CORE_STEPS.wait.id: {
      const until = waitUntil(step);
      if (until === "altitude") {
        const altitude = quantityOf(step, "altitude")?.in("m").valueOf();
        const direction = textOf(step, "direction");
        if (altitude === undefined) return notFlown;
        if (direction === "rising")
          return reading("vessel.flight", "altitudeAsl", ">=", altitude);
        if (direction === "falling")
          return reading("vessel.flight", "altitudeAsl", "<=", altitude);
        return notFlown;
      }
      if (until === "apoapsis" || until === "periapsis")
        return {
          end: {
            kind: "instant",
            topic: "vessel.orbit",
            field: until === "apoapsis" ? "apoapsisUt" : "periapsisUt",
          },
        };
      if (until === "sunlight" || until === "shadow")
        return reading(
          "vessel.light",
          "sunlit",
          "==",
          until === "sunlight" ? 1 : 0,
        );
      const hold = timedHold(step);
      if (hold && "duration" in hold)
        return { end: { kind: "delay", seconds: hold.duration } };
      if (hold && "ut" in hold) return { end: { kind: "at", ut: hold.ut } };
      return notFlown;
    }
    case ACTION_GROUP_KIND: {
      const spec = actionGroupOf(step);
      if (!spec) return notFlown;
      if (spec.when === "none") return { end: { kind: "now" } };
      const r = spec.reading;
      if (
        r === undefined ||
        !(r in ACTION_GROUP_READINGS) ||
        spec.limit === undefined
      )
        return notFlown;
      const cut = r.lastIndexOf(".");
      return reading(
        r.slice(0, cut),
        r.slice(cut + 1),
        spec.op,
        spec.limit,
        spec.sustain,
      );
    }
    default: {
      const own = stepKind(step.kind)?.aboardEnd?.(step.inputs);
      if (own)
        return reading(
          own.topic,
          own.field,
          own.op,
          own.value,
          own.sustain?.in("s").valueOf() ?? 0,
        );
      const hold = timedHold(step);
      if (hold && "duration" in hold)
        return { end: { kind: "delay", seconds: hold.duration } };
      if (hold && "ut" in hold) return { end: { kind: "at", ut: hold.ut } };
      if (step.kind === MANUAL_KIND)
        return {
          blind: `Step ${n} ends when Done is pressed, which the craft cannot see`,
        };
      return notFlown;
    }
  }
}

const OPS: Readonly<Record<string, ScetAlarmThresholdOp>> = {
  ">=": ScetAlarmThresholdOp.GreaterThanOrEqual,
  "<=": ScetAlarmThresholdOp.LessThanOrEqual,
  "==": ScetAlarmThresholdOp.Equal,
  "!=": ScetAlarmThresholdOp.NotEqual,
};

const EMPTY_CONDITION: Omit<ScetAlarmCondition, "kind"> = {
  ut: value("ut", 0),
  leadSeconds: value("s", 0),
  topic: "",
  fieldPath: "",
  op: ScetAlarmThresholdOp.GreaterThanOrEqual,
  threshold: 0,
  sustainSeconds: value("s", 0),
  contractId: "",
  parameterTitle: "",
  targetState: KspParameterState.Complete,
};

/** The alarm condition and delay, in seconds, an aboard end is armed as. */
export function conditionOf(end: AboardEnd): {
  condition: ScetAlarmCondition;
  afterSeconds: number;
} {
  switch (end.kind) {
    case "now":
      return {
        condition: { ...EMPTY_CONDITION, kind: ScetAlarmConditionKind.Time },
        afterSeconds: 0,
      };
    case "delay":
      return {
        condition: { ...EMPTY_CONDITION, kind: ScetAlarmConditionKind.Time },
        afterSeconds: Math.max(0, end.seconds),
      };
    case "at":
      return {
        condition: {
          ...EMPTY_CONDITION,
          kind: ScetAlarmConditionKind.Time,
          ut: value("ut", end.ut),
        },
        afterSeconds: 0,
      };
    case "instant":
      return {
        condition: {
          ...EMPTY_CONDITION,
          kind: ScetAlarmConditionKind.TopicInstant,
          topic: end.topic,
          fieldPath: end.field,
        },
        afterSeconds: 0,
      };
    case "reading":
      return {
        condition: {
          ...EMPTY_CONDITION,
          kind: ScetAlarmConditionKind.Threshold,
          topic: end.topic,
          fieldPath: end.field,
          op: OPS[end.op],
          threshold: end.value,
          sustainSeconds: value("s", Math.max(0, end.sustain)),
        },
        afterSeconds: 0,
      };
  }
}

/** One step's part in the plan the craft holds, before ids and fires are given. */
export interface AboardStep {
  step: string;
  name: string;
  end: AboardEnd;
  /** The group an armed Action group step fires, absent for a step that only moves the plan on. */
  group?: number;
}

/** The plan as the craft can hold it, and why it stops short when it does. */
export interface AboardProgram {
  /** The steps the craft works through, in order, up to the last Action group step. */
  steps: readonly AboardStep[];
  /** Why each Action group step the craft cannot reach cannot be armed, by step id. */
  blind: ReadonlyMap<string, string>;
}

/**
 * The plan as the craft holds it: every step up to the last Action group step,
 * each ended by its aboard condition, with an armed step's group fired when it
 * ends. Where a step's end is blind the chain stops before it: that step's own
 * reason, and "Follows step {n}, which the craft cannot see" for every Action
 * group step after it.
 */
export function aboardProgram(
  plan: FlightPlan,
  ctx: AboardContext,
): AboardProgram {
  let lastGroup = plan.steps.length - 1;
  while (lastGroup >= 0 && plan.steps[lastGroup].kind !== ACTION_GROUP_KIND)
    lastGroup -= 1;
  const steps: AboardStep[] = [];
  const blind = new Map<string, string>();
  let brokeAt: number | undefined;
  for (let i = 0; i <= lastGroup; i += 1) {
    const step = plan.steps[i];
    if (brokeAt !== undefined) {
      if (step.kind === ACTION_GROUP_KIND)
        blind.set(
          step.id,
          `Follows step ${brokeAt + 1}, which the craft cannot see`,
        );
      continue;
    }
    const aboard = aboardEndOf(plan.steps, i, ctx);
    if ("blind" in aboard) {
      if (step.kind === ACTION_GROUP_KIND) blind.set(step.id, aboard.blind);
      brokeAt = i;
      continue;
    }
    const spec = actionGroupOf(step);
    steps.push({
      step: step.id,
      name: spec
        ? spec.label === ""
          ? `Action group ${spec.group}`
          : spec.label
        : `Step ${i + 1}`,
      end: aboard.end,
      ...(spec?.armed ? { group: spec.group } : {}),
    });
  }
  return { steps, blind };
}

/** One aboard step as the upload sends it, under the alarm id the client keeps for it. */
export function uploadStepOf(
  s: AboardStep,
  id: string,
  endedAtUt?: number,
): PlanUploadStep {
  const { condition, afterSeconds } = conditionOf(s.end);
  return {
    id,
    name: s.name,
    condition,
    afterSeconds: value("s", afterSeconds),
    onFire:
      s.group === undefined
        ? []
        : [{ kind: ScetAlarmActionKind.ActionGroup, group: s.group }],
    stopsWarp: s.group !== undefined,
    endedAtUt: endedAtUt === undefined ? null : value("ut", endedAtUt),
  };
}
