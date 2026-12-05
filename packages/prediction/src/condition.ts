import {
  getBody,
  type PlanCondition,
  type PlanConditionResult,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { satisfies } from "./math";
import type { MomentSample, PredictionRun } from "./types";

/** What a condition reads of a run: the part of a {@link PredictionRun} that holds its path, samples, end and steps. */
export interface ConditionRun {
  samples: readonly MomentSample[];
  track: PredictionRun["track"];
  outcome: PredictionRun["outcome"];
  error?: string;
}

/** The craft at one moment of a run, as far as the run knows it: a quantity the run did not record is absent. */
interface Moment {
  t: number;
  body?: string;
  altitude?: number;
  apoapsis?: number;
  periapsis?: number;
  surfaceSpeed?: number;
  orbitalSpeed?: number;
  /** The speed the game's speed objectives read at this moment: the surface speed in the air and on the ground, the orbital speed above the air. */
  vesselSpeed?: number;
}

/** The moments of a run: its full samples, else its track, which holds the altitude alone. */
function momentsOf(run: ConditionRun): readonly Moment[] {
  if (run.samples.length > 0) {
    const last = run.samples.length - 1;
    const touchesDown = run.outcome.kind === "impact";
    return run.samples.map((s, i) => {
      const def = getBody(s.body);
      /* The run does not record the game's situation, so it is told from where the craft is: in the air of a body with one, or on the ground at the end of a run that lands. */
      const onSurface =
        def?.hasAtmosphere === true
          ? s.flight.altitudeAsl < def.maxAtmosphere
          : touchesDown && i === last;
      return {
        t: s.t,
        body: s.body,
        altitude: s.flight.altitudeAsl,
        apoapsis: s.orbit.apoapsis,
        periapsis: s.orbit.periapsis,
        surfaceSpeed: s.flight.surfaceSpeed,
        orbitalSpeed: s.flight.orbitalSpeed,
        vesselSpeed: onSurface ? s.flight.surfaceSpeed : s.flight.orbitalSpeed,
      };
    });
  }
  return run.track.map((p) => ({ t: p.t, body: p.body, altitude: p.altitude }));
}

/** Compares a recorded height with a target, or `undefined` for one the run did not record. */
function againstHeight(
  figure: number | undefined,
  op: ">=" | "<=",
  target: Value<"m">,
): boolean | undefined {
  if (figure === undefined) return undefined;
  return satisfies(op, value("m", figure).compare(target));
}

/** Compares a recorded speed with a target, or `undefined` for one the run did not record. */
function againstSpeed(
  figure: number | undefined,
  op: ">=" | "<=",
  target: Value<"m/s">,
): boolean | undefined {
  if (figure === undefined) return undefined;
  return satisfies(op, value("m/s", figure).compare(target));
}

/**
 * Whether a state condition holds at a moment: `undefined` when the run did
 * not record what it needs, and `false` for a body the craft is not about.
 */
function holds(c: PlanCondition, m: Moment): boolean | undefined {
  switch (c.kind) {
    case "value": {
      if (c.body !== undefined) {
        if (m.body === undefined) return undefined;
        if (m.body !== c.body) return false;
      }
      switch (c.quantity) {
        case "altitude":
          return againstHeight(m.altitude, c.op, c.value);
        case "apoapsis":
          return againstHeight(m.apoapsis, c.op, c.value);
        case "periapsis":
          return againstHeight(m.periapsis, c.op, c.value);
        case "surface speed":
          return againstSpeed(m.surfaceSpeed, c.op, c.value);
        case "orbital speed":
          return againstSpeed(m.orbitalSpeed, c.op, c.value);
        case "vessel speed":
          return againstSpeed(m.vesselSpeed, c.op, c.value);
      }
      return undefined;
    }
    case "orbit":
      if (m.body === undefined) return undefined;
      return m.body === c.body
        ? againstHeight(m.periapsis, ">=", c.above)
        : false;
    case "body":
      return m.body === undefined ? undefined : m.body === c.body;
    case "all": {
      const parts = c.of.map((part) => holds(part, m));
      if (parts.includes(false)) return false;
      return parts.includes(undefined) ? undefined : true;
    }
    default:
      return undefined;
  }
}

/**
 * A landing is met when the run ends on the ground at or under the speed the
 * craft survives, as the game has it: a part meeting the ground faster than its
 * crash tolerance is destroyed. Unknown when the run did not work out what the
 * craft survives, as when the attitude it arrives in is not known.
 */
function landing(
  c: Extract<PlanCondition, { kind: "landed" }>,
  run: ConditionRun,
): PlanConditionResult {
  const end = run.outcome;
  if (end.kind !== "impact") return stoppedShort(run) ? UNKNOWN : MISSED;
  const body = end.body ?? momentsOf(run).at(-1)?.body;
  if (c.body !== undefined) {
    if (body === undefined) return UNKNOWN;
    if (body !== c.body) return MISSED;
  }
  if (end.touchdownLimit === undefined) return UNKNOWN;
  return value("m/s", end.speed).lessThanOrEqual(
    value("m/s", end.touchdownLimit),
  )
    ? { kind: "met", at: value("s", end.t) }
    : MISSED;
}

/** The figure of a moment that a value condition reads, or `undefined` when the run did not record it. */
function figureOf(
  quantity: Extract<PlanCondition, { kind: "value" }>["quantity"],
  m: Moment,
): number | undefined {
  switch (quantity) {
    case "altitude":
      return m.altitude;
    case "apoapsis":
      return m.apoapsis;
    case "periapsis":
      return m.periapsis;
    case "surface speed":
      return m.surfaceSpeed;
    case "orbital speed":
      return m.orbitalSpeed;
    case "vessel speed":
      return m.vesselSpeed;
  }
  return undefined;
}

/**
 * How near a run comes to a single value condition: the highest figure it
 * reaches for a floor (`>=`), the lowest for a ceiling (`<=`), over the moments
 * it is about the condition's body. `undefined` for any other condition, or
 * when the run recorded no such figure. Useful for telling the operator what a
 * run that misses a condition did reach. Used by the Flight Plan's objective
 * rows.
 */
export function closestApproach(
  c: PlanCondition,
  run: ConditionRun,
): Value<"m"> | Value<"m/s"> | undefined {
  if (c.kind !== "value") return undefined;
  const figures = momentsOf(run)
    .filter((m) => c.body === undefined || m.body === c.body)
    .map((m) => figureOf(c.quantity, m))
    .filter((f): f is number => f !== undefined && Number.isFinite(f));
  if (figures.length === 0) return undefined;
  const best = c.op === ">=" ? Math.max(...figures) : Math.min(...figures);
  return c.quantity === "altitude" ||
    c.quantity === "apoapsis" ||
    c.quantity === "periapsis"
    ? value("m", best)
    : value("m/s", best);
}

/** Whether a run stopped before its flight was over, on an error or at its time limit. */
function stoppedShort(run: ConditionRun): boolean {
  return (
    run.error !== undefined ||
    (run.outcome.kind === "flying" && run.outcome.timeCapped === true)
  );
}

const MISSED: PlanConditionResult = { kind: "missed" };
const UNKNOWN: PlanConditionResult = { kind: "unknown" };

/**
 * Whether one predicted flight meets a condition: the time it first does, held
 * for the condition's hold time where it has one, that it never does, or that
 * the run did not record what the condition reads. An altitude with a
 * direction counts only a crossing of it that way. A run that stopped on an
 * error, or was cut at its time limit, and had not met the condition by then is
 * unknown rather than missed.
 * A landing is judged by the run's `touchdownLimit`. Used by the Flight Plan's contract objective rows on the main run.
 */
export function evaluateCondition(
  c: PlanCondition,
  run: ConditionRun,
): PlanConditionResult {
  if (c.kind === "landed") return landing(c, run);
  const hold = "hold" in c && c.hold ? c.hold : value("s", 0);
  const direction =
    c.kind === "value" && c.quantity === "altitude" ? c.direction : undefined;
  let heldFrom: number | undefined;
  let before: Moment | undefined;
  let beforeHolds: boolean | undefined;
  const moments = momentsOf(run);
  let unsure = moments.length === 0;
  for (const m of moments) {
    const now = holds(c, m);
    if (now === undefined) unsure = true;
    if (now !== true) heldFrom = undefined;
    if (now === true && heldFrom === undefined) {
      const rising =
        before?.altitude !== undefined &&
        m.altitude !== undefined &&
        m.altitude > before.altitude;
      const crossing =
        direction === undefined ||
        (beforeHolds === false && rising === (direction === "rising"));
      if (crossing) heldFrom = m.t;
    }
    if (
      heldFrom !== undefined &&
      value("s", m.t - heldFrom).greaterThanOrEqual(hold)
    ) {
      return { kind: "met", at: value("s", heldFrom).plus(hold) };
    }
    before = m;
    beforeHolds = now;
  }
  return unsure || stoppedShort(run) ? UNKNOWN : MISSED;
}
