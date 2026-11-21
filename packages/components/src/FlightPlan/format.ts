import { SIMULATED_RUNS, shareOfRuns } from "@ksp-gonogo/core";
import { type Tone, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { NULL_DISPLAY, writeQuantity } from "@ksp-gonogo/ui-kit";
import type { IntentTrigger, PlanStep } from "./plan";
import type { IntentStatus, PlanState, StepStatus } from "./scoring";
import { stepKind } from "./stepKinds";

/** Δv, headings and percentages read in whole units; lengths keep the kit's precision. */
const WHOLE = { decimals: 0 } as const;

/** A figure, or the null display when there is none. */
export const wholeFigure = (v: Value<string> | undefined): string =>
  v === undefined ? NULL_DISPLAY : writeQuantity(v, WHOLE);

/** A Δv margin, signed so a surplus reads as one. */
export function signed(v: Value<"m/s"> | undefined): string {
  if (v === undefined) return NULL_DISPLAY;
  return v.isPositive()
    ? `+${writeQuantity(v, WHOLE)}`
    : writeQuantity(v, WHOLE);
}

/** A time since lift-off, as the launch clock shows it. */
export const missionClock = (t: Value<"s">): string => `T+${writeQuantity(t)}`;

/** The caution for a prediction whose runs lose control: when the first does, and in what share of them. */
export const controlLossLabel = (loss: {
  at: number;
  runs: number;
  of: number;
}): string =>
  `Loses control at ${missionClock(value("s", Math.round(loss.at)))} in ${shareOfRuns(loss.runs, loss.of) ?? NULL_DISPLAY} of ${SIMULATED_RUNS}`;

export function stepName(step: PlanStep): string {
  return stepKind(step.kind)?.name ?? step.kind;
}

/** The step's own target, drawn beside its name. */
export function stepTarget(step: PlanStep): string | undefined {
  const v = (k: string) => step.inputs[k];
  switch (step.kind) {
    case "launch":
      return typeof v("heading") === "number"
        ? writeQuantity(value("°", v("heading") as number), WHOLE)
        : undefined;
    case "reach-orbit":
      return typeof v("periapsis") === "number"
        ? writeQuantity(value("m", v("periapsis") as number))
        : undefined;
    case "transfer":
      return typeof v("to") === "string" ? (v("to") as string) : undefined;
    case "land":
      return typeof v("on") === "string" ? (v("on") as string) : undefined;
    case "wait-time":
      return typeof v("duration") === "number"
        ? writeQuantity(value("s", v("duration") as number))
        : undefined;
    case "wait-ut":
      return typeof v("ut") === "number"
        ? `UT ${Math.round(v("ut") as number)}`
        : undefined;
    case "wait-orbit":
      return typeof v("at") === "string" ? (v("at") as string) : undefined;
    case "wait-node":
      return typeof v("node") === "number" ? `node ${v("node")}` : undefined;
    case "wait-altitude":
      return typeof v("altitude") === "number"
        ? writeQuantity(value("m", v("altitude") as number))
        : undefined;
    case "wait-phase":
      return typeof v("angle") === "number" && typeof v("to") === "string"
        ? `${writeQuantity(value("°", v("angle") as number), WHOLE)} to ${v("to")}`
        : undefined;
    default:
      return inputsText(step);
  }
}

/** A step kind's inputs as set, in the order the kind lists them, for a kind with no wording of its own. */
function inputsText(step: PlanStep): string | undefined {
  const def = stepKind(step.kind);
  if (!def) return undefined;
  const parts = Object.entries(def.inputs).flatMap(([key, input]) => {
    const set = step.inputs[key];
    if (typeof set === "string") return set ? [set] : [];
    if (typeof set !== "number") return [];
    if (input.unit === "km") return [writeQuantity(value("m", set))];
    if (input.unit === "s") return [writeQuantity(value("s", set))];
    if (input.unit === "°") return [writeQuantity(value("°", set), WHOLE)];
    if (input.unit === "%")
      return [writeQuantity(value("%", set * 100), WHOLE)];
    return [String(set)];
  });
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function triggerText(t: IntentTrigger): string {
  if (t.kind === "time") return missionClock(value("s", t.at));
  return `${t.op === ">=" ? "≥" : "≤"} ${writeQuantity(value("m", t.value))}`;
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
): { label: string; tone: Tone } {
  if (loss)
    return {
      label: "Control loss",
      tone: loss.runs >= loss.of ? "nogo" : "caution",
    };
  return planBadge(state);
}

/** True when some step of the plan needs Δv, so its Need, Left, Margin and Reserve say something. */
export const needsAnyDv = (steps: readonly { step: PlanStep }[]): boolean =>
  steps.some((s) => (s.step.needsDv ?? 0) > 0);

/** What an intent's right-hand column shows: when it fired, the live value or the time to go, and whether it is late. */
export function intentResult(
  trigger: IntentTrigger,
  status: IntentStatus,
  live: {
    missionTime?: Value<"s">;
    altitude?: Value<"m">;
    apoapsis?: Value<"m">;
    body?: string;
  },
): { text: string; late: boolean } | undefined {
  if (status.kind === "fired") {
    return { text: missionClock(status.at), late: false };
  }
  const late = status.kind === "overdue";
  if (trigger.kind === "time") {
    if (live.missionTime === undefined) return undefined;
    const to = value("s", trigger.at).minus(live.missionTime);
    return {
      text: to.isNegative()
        ? `+${writeQuantity(to.abs())}`
        : `in ${writeQuantity(to)}`,
      late,
    };
  }
  // A value measured over another body says nothing about this trigger yet.
  if (trigger.body !== undefined && live.body !== trigger.body)
    return undefined;
  const v = trigger.quantity === "altitude" ? live.altitude : live.apoapsis;
  return v === undefined ? undefined : { text: writeQuantity(v), late };
}
