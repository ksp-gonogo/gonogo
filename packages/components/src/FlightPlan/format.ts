/**
 * Words for the Flight Plan's steps and figures, pure so the card, the heading and the tests share them.
 *
 * Not a reckoner: the Δv figures here are the median and range of what the predicted runs already measured at each step, written as text. Nothing is advanced from a reading with time, and the figures sit on the plan's own prediction, which is no channel, while `registerReckoner` takes a `TopicId`.
 */
import {
  ACTION_GROUP_KIND,
  ACTION_GROUP_READINGS,
  actionGroupOf,
  FIXED_DV_BURN,
  SIMULATED_RUNS,
  shareOfRuns,
  timedHold,
} from "@ksp-gonogo/core";
import {
  type Tone,
  type Value,
  value,
  vectorMagnitude,
} from "@ksp-gonogo/sitrep-sdk";
import {
  NULL_DISPLAY,
  speakFullDuration,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { countOf, quantityOf, textOf } from "./inputs";
import { MANEUVER, type PlanStep } from "./plan";
import type { PlanState, StepStatus } from "./scoring";
import { stepKind } from "./stepKinds";
import { NO_PREDICTION } from "./unsupported";

/** Δv, headings and percentages read in whole units; lengths keep the kit's precision. */
const WHOLE = { decimals: 0 } as const;

/** A figure, or the null display when there is none. */
export const wholeFigure = (v: Value<string> | undefined): string =>
  v === undefined ? NULL_DISPLAY : writeQuantity(v, WHOLE);

const wholeDv = (m: number): string =>
  wholeFigure(value("m/s", Math.max(0, m)));

/** The median Δv, left or used, of the predicted runs that reached a step. */
export const dvLeftMedian = (left: { median: number }): string =>
  wholeDv(left.median);

/** The lowest and highest Δv, left or used, across the runs that reached the step, or `undefined` when they agree. */
export const dvLeftRange = (left: {
  min: number;
  max: number;
}): string | undefined =>
  left.min === left.max
    ? undefined
    : `${wholeDv(left.min)} to ${wholeDv(left.max)}`;

/**
 * The heading's Δv figure before a flight: the Δv the predicted runs had left
 * after the last step any run reached, with the step named when it is not the
 * plan's last. `undefined` when no run reached a step.
 */
export function forecastDvDetail(
  steps: readonly { runs?: { dvLeft?: { median: number } } }[],
): string | undefined {
  const at = steps.reduce((last, s, i) => (s.runs?.dvLeft ? i : last), -1);
  const left = steps[at]?.runs?.dvLeft;
  if (!left) return undefined;
  const after = at < steps.length - 1 ? ` after step ${at + 1}` : "";
  return `Δv left ${dvLeftMedian(left)}${after}`;
}

/** A Δv margin, signed so a surplus reads as one. */
export function signed(v: Value<"m/s"> | undefined): string {
  if (v === undefined) return NULL_DISPLAY;
  return v.isPositive()
    ? `+${writeQuantity(v, WHOLE)}`
    : writeQuantity(v, WHOLE);
}

/** A time since lift-off, as the launch clock shows it. */
export const missionClock = (t: Value<"s">): string => `T+${writeQuantity(t)}`;

/** The readings an Action group step can wait on, as the alarms editor names them. */
const READING_NAME: Readonly<Record<string, string>> = {
  "vessel.flight.altitudeAsl": "Altitude (sea level)",
  "vessel.flight.surfaceSpeed": "Surface speed",
  "vessel.flight.verticalSpeed": "Vertical speed",
  "vessel.flight.orbitalSpeed": "Orbital speed",
  "vessel.orbit.timeToAp": "Time to apoapsis",
};

/** The caution for a prediction whose runs lose control: when the first does, and in what share of them. */
export const controlLossLabel = (loss: {
  at: number;
  runs: number;
  of: number;
}): string =>
  `Loses control at ${missionClock(value("s", Math.round(loss.at)))} in ${shareOfRuns(loss.runs, loss.of) ?? NULL_DISPLAY} of ${SIMULATED_RUNS}`;

/** A step's name: its kind's, or for a manoeuvre node's burn, which no kind offers, {@link FIXED_DV_BURN}. */
export function stepName(step: PlanStep): string {
  if (step.kind === "burn") return FIXED_DV_BURN;
  return stepKind(step.kind)?.name ?? step.kind;
}

/** A wait's duration spelled whole when its target writes it short, or `undefined` for a step with nothing more to say. */
export function stepTargetHint(step: PlanStep): string | undefined {
  const duration =
    step.kind === "wait-time" ? quantityOf(step, "duration") : undefined;
  return duration === undefined ? undefined : speakFullDuration(duration);
}

/** The step's own target, drawn beside its name. `burned` is the time a settling step's source burns in the prediction, which stands in for the time the step was given. */
export function stepTarget(
  step: PlanStep,
  burned?: number,
): string | undefined {
  const quantity = (k: string, options?: typeof WHOLE) => {
    const v = quantityOf(step, k);
    return v === undefined ? undefined : writeQuantity(v, options);
  };
  switch (step.kind) {
    case "launch":
      return quantity("heading", WHOLE);
    case "take-off":
      return quantity("until", WHOLE);
    case "reach-orbit":
      return quantity("periapsis");
    case "transfer":
      return textOf(step, "to");
    case "land":
      return textOf(step, "on");
    case ACTION_GROUP_KIND: {
      const spec = actionGroupOf(step);
      if (!spec) return undefined;
      const unit = ACTION_GROUP_READINGS[spec.reading ?? ""]?.unit ?? "m";
      const when =
        spec.when === "time"
          ? missionClock(value("s", spec.after ?? 0))
          : spec.when === "threshold" &&
              spec.reading !== undefined &&
              spec.limit !== undefined
            ? `${READING_NAME[spec.reading] ?? spec.reading} ${spec.op} ${writeQuantity({ magnitude: spec.limit, unit })}${spec.vantage === "command" ? " (received)" : ""}`
            : undefined;
      return [`AG${spec.group}`, spec.label, when]
        .filter((x) => x !== undefined && x !== "")
        .join(" \u00b7 ");
    }
    case "manual": {
      const time = timedHold(step);
      const when =
        time === undefined
          ? undefined
          : "duration" in time
            ? writeQuantity(value("s", time.duration))
            : writeQuantity(value("ut", time.ut));
      return [textOf(step, "label"), when].filter(Boolean).join(" · ");
    }
    case "wait-time":
      return quantity("duration");
    case "wait-ut": {
      const ut = quantityOf(step, "ut");
      return ut === undefined ? undefined : writeQuantity(ut);
    }
    case "wait-orbit":
      return textOf(step, "at");
    case "wait-node": {
      const node = countOf(step, "node");
      return node === undefined ? undefined : `node ${node}`;
    }
    case "wait-altitude": {
      const height = quantity("altitude");
      const way = textOf(step, "direction");
      return height !== undefined && (way === "rising" || way === "falling")
        ? `${height} ${way}`
        : height;
    }
    case "wait-phase": {
      const to = textOf(step, "to");
      const angle = quantity("angle", WHOLE);
      return angle !== undefined && to !== undefined
        ? `${angle} to ${to}`
        : undefined;
    }
    case "settle-propellant": {
      const source = textOf(step, "source");
      const time =
        burned === undefined
          ? quantity("duration")
          : writeQuantity(value("s", burned));
      const motors = countOf(step, "count");
      return source === undefined || time === undefined
        ? undefined
        : `${motors !== undefined && motors > 1 ? `${motors} × ` : ""}${source}, ${time}`;
    }
    case "target":
      return textOf(step, "target");
    case MANEUVER: {
      const speed = (k: string) =>
        quantityOf(step, k)?.in("m/s") ?? value("m/s", 0);
      return writeQuantity(
        vectorMagnitude({
          x: speed("prograde"),
          y: speed("normal"),
          z: speed("radial"),
        }),
        WHOLE,
      );
    }
    default:
      return stepKind(step.kind)?.target?.(step.inputs) ?? inputsText(step);
  }
}

/** A step kind's inputs as set, in the order the kind lists them, for a kind with no wording of its own. */
function inputsText(step: PlanStep): string | undefined {
  const def = stepKind(step.kind);
  if (!def) return undefined;
  const parts = Object.keys(def.inputs).flatMap((key) => {
    const set = step.inputs[key];
    if (typeof set === "string") return set ? [set] : [];
    if (typeof set === "number") return [String(set)];
    const held = quantityOf(step, key);
    return held === undefined ? [] : [writeQuantity(held)];
  });
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** The share of a prediction's runs that met a step, such as "92%". Every run meeting it leaves the badge to say so alone. */
const count = (runs: { met: number; of: number } | undefined) =>
  runs && runs.met < runs.of ? shareOfRuns(runs.met, runs.of) : undefined;

/**
 * A step's state as a badge word, with the figure that goes beside it: when a
 * done step finished, or how far short a step is. The figure stays out of the
 * badge so its unit keeps its case.
 */
export function stepBadge(
  status: StepStatus,
  /** How many of a prediction's runs met the step, drawn beside the state as a share. */
  runs?: { met: number; of: number },
): { label: string; tone: Tone; figure?: string } | undefined {
  switch (status.kind) {
    case "done":
      return {
        label: "Done",
        tone: "neutral",
        figure: missionClock(status.at),
      };
    case "failed":
      return {
        label: "Failed",
        tone: "nogo",
        figure: missionClock(status.at),
      };
    case "met":
      return { label: "Met", tone: "go", figure: count(runs) };
    case "marginal":
      return { label: "Marginal", tone: "caution", figure: count(runs) };
    case "short":
      return {
        label: "Short",
        tone: "nogo",
        figure: writeQuantity(status.by.scaled(-1), WHOLE),
      };
    case "likely-to-fail":
      return {
        label: "Likely to fail",
        tone: "nogo",
        figure: status.met > 0 ? shareOfRuns(status.met, status.of) : undefined,
      };
    default:
      return undefined;
  }
}

/* A failing verdict is a forecast from Δv or from predicted runs, so it is worded as one. */
const FAIL_LABEL = "Exp. fail at step";

export function planBadge(state: PlanState): { label: string; tone: Tone } {
  switch (state.kind) {
    case "on-plan":
      return { label: "On plan", tone: "go" };
    case "marginal":
      return { label: "Marginal", tone: "caution" };
    case "off-plan":
      return { label: "Off plan", tone: "caution" };
    case "fails-at":
      return { label: `${FAIL_LABEL} ${state.step}`, tone: "nogo" };
    case "unknown":
      return { label: "Not known", tone: "neutral" };
  }
}

/**
 * The plan's one verdict badge. A prediction that loses control outranks the
 * Δv state, since a craft that tumbles does not fly the plan whatever its
 * margin; without one the verdict is the plan's state. A loss in every
 * simulated run is a failure, in some of them a caution.
 */
export function planVerdict(
  state: PlanState,
  loss: { runs: number; of: number } | undefined,
  noPrediction: boolean | string = false,
  /** True when the prediction's main run is a plan that can never end. */
  neverEnds = false,
): { label: string; tone: Tone } {
  if (noPrediction)
    return {
      label: typeof noPrediction === "string" ? noPrediction : NO_PREDICTION,
      tone: "caution",
    };
  if (loss)
    return {
      label: "Control loss",
      tone: loss.runs >= loss.of ? "nogo" : "caution",
    };
  if (neverEnds) return { label: "Does not end", tone: "caution" };
  return planBadge(state);
}

/** True when some step of the plan needs Δv, so its Need, Left, Margin and Reserve say something. */
export const needsAnyDv = (steps: readonly { step: PlanStep }[]): boolean =>
  steps.some((s) => s.step.needsDv?.isPositive() === true);

/**
 * The one line a step with no verdict gives for having none: the resources its
 * result rests on that the prediction does not know, each named once. A model
 * can hold one resource in many stores under one name, such as an experiment's
 * data for each body it can record over.
 */
export function unknownReason(
  unknown: readonly { resource: string; name?: string }[],
): string {
  const names = [...new Set(unknown.map((u) => u.name ?? u.resource))];
  return `${names.join(", ")} not known`;
}
