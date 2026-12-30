/**
 * Words for the Flight Plan's steps and figures, pure so the card, the heading and the tests share them.
 */

import {
  ACTION_GROUP_KIND,
  ACTION_GROUP_READINGS,
  actionGroupOf,
  burnMomentOf,
  CORE_STEPS,
  FIXED_DV_BURN,
  SIMULATED_RUNS,
  type StepMiss,
  shareOfRuns,
  timedHold,
  waitUntil,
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
import { FLOWN_COST, MANEUVER, type PlanStep } from "./plan";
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
export const READING_NAME: Readonly<Record<string, string>> = {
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

/** A wait's duration spelled whole when its target writes it short, what is missing from a target that cannot be written, or `undefined` for a step with nothing more to say. */
export function stepTargetHint(step: PlanStep): string | undefined {
  const duration =
    waitUntil(step) === "time elapsed"
      ? quantityOf(step, "duration")
      : undefined;
  return duration === undefined ? undefined : speakFullDuration(duration);
}

/** Whole-number formatting for a step's quantity that is a whole number in the unit it is written in, else the default decimals. */
function wholeWhenWhole(step: PlanStep, key: string): typeof WHOLE | undefined {
  const v = quantityOf(step, key);
  return v?.isWhole() ? WHOLE : undefined;
}

/** The altitude a Launch step clears before it hands over: its own, or the one the pilot flies to when it names none. */
function clearAltitude(step: PlanStep): Value<"m"> {
  return (
    quantityOf(step, "clearAltitude") ?? CORE_STEPS.launch.inputs.clearAltitude
  ).in("m");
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
    case "launch": {
      const heading = quantity("heading", WHOLE);
      const asked = quantityOf(step, "clearAltitude");
      const height = asked
        ? writeQuantity(asked, wholeWhenWhole(step, "clearAltitude"))
        : writeQuantity(CORE_STEPS.launch.inputs.clearAltitude, WHOLE);
      return heading !== undefined && height !== undefined
        ? `${heading} to ${height}`
        : (heading ?? height);
    }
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
        spec.when === "threshold" &&
        spec.reading !== undefined &&
        spec.limit !== undefined
          ? `${READING_NAME[spec.reading] ?? spec.reading} ${spec.op} ${writeQuantity({ magnitude: spec.limit, unit })}`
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
    case CORE_STEPS.wait.id:
      return waitTarget(step, quantity);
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
      const moment = burnMomentOf(step);
      const dv = writeQuantity(
        vectorMagnitude({
          x: speed("prograde"),
          y: speed("normal"),
          z: speed("radial"),
        }),
        WHOLE,
      );
      return moment ? `${dv} at ${moment}` : dv;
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
    case "run-cut":
      return {
        label: RUN_CUT,
        tone: "caution",
        figure: status.met > 0 ? shareOfRuns(status.met, status.of) : undefined,
      };
    default:
      return undefined;
  }
}

/** The badge for a plan, or a step of one, that there is no verdict on. */
export const NOT_KNOWN_BADGE = { label: "Not known", tone: "neutral" } as const;

/** The badge of a step the predicted run had not reached when a script read something the prediction does not carry. */
export const NOT_PREDICTED_BADGE = {
  label: "Not predicted",
  tone: "neutral",
} as const;

/** The badge of a step the predicted run ended without reaching. */
export const NOT_REACHED_BADGE = {
  label: "Not reached",
  tone: "neutral",
} as const;

/* Worded as a forecast, since it comes from Δv or from predicted runs. */
const FAIL_LABEL = "Exp. fail at step";

/** The verdict for a plan with a step that has failed in flight. */
const FAILED_LABEL = "Failed at step";

/** The verdict for a plan, or a step of one, that a prediction cut at its time limit never got to. */
const RUN_CUT = "Run cut";

/** The verdict for a plan flown as planned. */
const ON_PLAN = "On plan";

export function planBadge(state: PlanState): { label: string; tone: Tone } {
  switch (state.kind) {
    case "on-plan":
      return { label: ON_PLAN, tone: "go" };
    case "marginal":
      return { label: "Marginal", tone: "caution" };
    case "off-plan":
      return { label: "Off plan", tone: "caution" };
    case "fails-at":
      return { label: `${FAIL_LABEL} ${state.step}`, tone: "nogo" };
    case "failed-at":
      return { label: `${FAILED_LABEL} ${state.step}`, tone: "nogo" };
    case "run-cut":
      return { label: RUN_CUT, tone: "caution" };
    case "unknown":
      return NOT_KNOWN_BADGE;
  }
}

/**
 * The plan's one verdict badge. A prediction that loses control outranks the
 * Δv state, since a craft that tumbles does not fly the plan whatever its
 * margin; without one the verdict is the plan's state. A loss in every
 * simulated run is a failure, in some of them a caution. A step that has
 * failed in flight outranks them all.
 */
export function planVerdict(
  state: PlanState,
  loss: { runs: number; of: number } | undefined,
  noPrediction: boolean | string = false,
  /** True when the prediction's main run is a plan that can never end. */
  neverEnds = false,
  /** True when the prediction's main run was cut at its time limit before a step of the plan. */
  cut = false,
): { label: string; tone: Tone } {
  if (state.kind === "failed-at") return planBadge(state);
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
  if (cut && state.kind !== "fails-at")
    return { label: RUN_CUT, tone: "caution" };
  return planBadge(state);
}

/**
 * A plan's badge, and the work under way said beside it. While planning, the
 * prediction under way is said in place of a verdict until one is known, a
 * plan on plan has no badge but that work, and any other verdict keeps its
 * badge with the work beside it. In flight the verdict stands alone. A step
 * that has `failed` keeps the badge throughout.
 */
export function planningBadge(
  verdict: { label: string; tone: Tone },
  planning: boolean,
  pending: string | undefined,
  progress: string | undefined,
  failed = false,
): { badge?: { label: string; tone: Tone }; beside?: string } {
  if (!planning) return { badge: verdict };
  if (pending !== undefined && !failed)
    return { badge: { label: pending, tone: "neutral" } };
  if (verdict.label === ON_PLAN)
    return progress ? { badge: { label: progress, tone: "neutral" } } : {};
  return { badge: verdict, beside: progress };
}

/** True when some step of the plan needs Δv, so its Need, Left, Margin and Reserve say something. */
export const needsAnyDv = (steps: readonly { step: PlanStep }[]): boolean =>
  steps.some(
    (s) =>
      s.step.needsDv?.isPositive() === true ||
      (s.step.needsDv === undefined && FLOWN_COST.has(s.step.kind)),
  );

/** How many unknown resources a step card names in its line before the rest sit behind a disclosure. */
const UNKNOWN_NAMED = 3;

/**
 * The line a step with no verdict gives for having none: the resources its
 * result rests on that the prediction does not know, each named once, the
 * first few in the line and the rest in `more`. A model can hold one resource
 * in many stores under one name, such as an experiment's data for each body it
 * can record over.
 */
export function unknownReason(
  unknown: readonly { resource: string; name?: string }[],
): { line: string; more: readonly string[] } {
  const names = [...new Set(unknown.map((u) => u.name ?? u.resource))];
  const head = names.slice(0, UNKNOWN_NAMED);
  const more = names.slice(UNKNOWN_NAMED);
  return {
    line:
      more.length > 0
        ? `${head.join(", ")} and ${more.length} more not known`
        : `${head.join(", ")} not known`,
    more,
  };
}

/** What the planning pane says while the prediction on show was flown for the plan or craft as they were before the last change. */
export const OUT_OF_DATE = "Out of date";

/** What the planning pane says while a prediction is flown: how long its main run has flown, then the share of its runs flown once that run is back. */
export function simulatingLabel(simulating: {
  runs?: number;
  of?: number;
  seconds?: number;
}): string {
  if (simulating.runs === undefined || simulating.of === undefined)
    return simulating.seconds === undefined
      ? "Simulating"
      : `Simulating ${missionClock(value("s", simulating.seconds))}`;
  return `Simulating ${shareOfRuns(simulating.runs, simulating.of) ?? ""}`.trimEnd();
}

/** How a run ended, as words that follow the run's name. */
function endedAs(outcome: Extract<StepMiss, { outcome: unknown }>["outcome"]) {
  switch (outcome.kind) {
    case "impact":
      return `landed at ${writeQuantity(value("m/s", outcome.speed), WHOLE)}${outcome.body ? ` on ${outcome.body}` : ""}`;
    case "orbit":
      return Number.isFinite(outcome.apoapsis)
        ? `ended in orbit, periapsis ${writeQuantity(value("m", outcome.periapsis).in("km"))}`
        : "ended on an escape path";
    case "flying":
      if (outcome.timeCapped) return "was cut at the time limit";
      return outcome.scriptRunning
        ? "ended with a script still running"
        : "was still flying when it ended";
    case "resting":
      return "never left the ground";
    case "off-runway":
      return `ran off the runway at ${writeQuantity(value("m/s", outcome.speed), WHOLE)}`;
  }
}

/**
 * How far the prediction's main run got toward the altitude a Launch step
 * clears, as "Reached 1.7 km of 10 km", the pilot's own altitude standing in
 * for a step that names none. `apex` is the main run's highest point in metres
 * above sea level. With `named` the run's name leads, for a prediction of
 * several runs. `undefined` for any other step, or a Launch the run did reach.
 */
export function progressToward(
  step: PlanStep,
  apex: number | undefined,
  named: boolean,
): string | undefined {
  if (step.kind !== "launch" || apex === undefined) return undefined;
  const asked = clearAltitude(step);
  if (value("m", apex).greaterThanOrEqual(asked)) return undefined;
  const got = writeQuantity(value("m", apex).in("km"));
  const askedKm = asked.in("km");
  const of = writeQuantity(askedKm, askedKm.isWhole() ? WHOLE : undefined);
  if (!named) return `Reached ${got} of ${of}`;
  return `Main run reached ${got} of ${of}`;
}

/**
 * Why a step is likely to fail, as a badge's tip: how many runs met it, or
 * `progress` toward the step's target where there is one, then why the run the
 * tiles read did not reach it, where that run is the main run: a tip with
 * `progress` says nothing of another run. `run` is that run's number, 0 for
 * the main run. The count names its runs: the drawn runs, which leave out
 * the main run, or the main run where it is the only run flown.
 */
export function likelyToFailTip(
  status: { met: number; of: number; drawn?: true },
  miss: StepMiss | undefined,
  run: number,
  progress?: string,
): string {
  if (progress !== undefined && run !== 0) return progress;
  const name = run === 0 ? "Main run" : `Run ${run}`;
  if (!status.drawn && status.of === 1 && run === 0) {
    const share =
      progress ?? `${status.met === 1 ? "Met" : "Not met"} in the main run`;
    if (!miss) return share;
    return "reason" in miss
      ? `${share}: ${miss.reason}`
      : `${share}, which ${endedAs(miss.outcome)}`;
  }
  const runs = status.of === 1 ? "run" : "runs";
  const share =
    progress ??
    `Met in ${status.met} of ${status.of} ${status.drawn ? `drawn ${runs}` : runs}`;
  if (!miss) return share;
  return "reason" in miss
    ? `${share}. ${name}: ${miss.reason}`
    : `${share}. ${name} ${endedAs(miss.outcome)}`;
}

/**
 * Why a step reads as cut, as a badge's tip: that the main run was stopped at
 * its time limit before the step was met, or how many of several runs met it
 * and how many were stopped first.
 */
export function runCutTip(status: {
  met: number;
  of: number;
  cut: number;
  drawn?: true;
}): string {
  if (!status.drawn && status.of === 1)
    return "Main run was cut at the time limit before this step was met";
  const runs = status.of === 1 ? "run" : "runs";
  return `Met in ${status.met} of ${status.of} ${status.drawn ? `drawn ${runs}` : runs}, ${status.cut} cut at the time limit before meeting it`;
}

/* What ends a wait, drawn beside its name: the time, the moment of the orbit, or the condition's own figure. */
function waitTarget(
  step: PlanStep,
  quantity: (k: string, options?: typeof WHOLE) => string | undefined,
): string | undefined {
  const until = waitUntil(step);
  switch (until) {
    case undefined:
      return undefined;
    case "time elapsed":
      return quantity("duration");
    case "game time": {
      const ut = quantityOf(step, "ut");
      return ut === undefined ? undefined : writeQuantity(ut);
    }
    case "maneuver node": {
      const node = countOf(step, "node");
      return node === undefined ? undefined : `node ${node}`;
    }
    case "altitude": {
      const height = quantity("altitude");
      const way = textOf(step, "direction");
      return height !== undefined && (way === "rising" || way === "falling")
        ? `${height} ${way}`
        : height;
    }
    case "phase angle": {
      const to = textOf(step, "to");
      const angle = quantity("angle", WHOLE);
      return angle !== undefined && to !== undefined
        ? `${angle} to ${to}`
        : undefined;
    }
    default:
      return until;
  }
}
