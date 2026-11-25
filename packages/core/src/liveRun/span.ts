import type { StageDeltaVEntry, VesselOrbit } from "@ksp-gonogo/sitrep-sdk";
import { num } from "../planning/editorAdapter";

export interface SpanReadings {
  orbit: VesselOrbit;
  /** The game time the run starts at. */
  baseUt: number;
  /** The throttle the craft holds now. */
  throttle: number;
  /** What `dv.stages` lists of the craft's stages, with each one's burn time at full throttle. */
  stages: readonly StageDeltaVEntry[];
  /** True for a craft at rest on the ground or afloat. */
  resting: boolean;
  /** Seconds the body the craft is about takes to turn once. */
  rotationPeriod: number | undefined;
  /** Seconds from the start at which a command the run cannot apply reaches the craft. */
  capAt?: { t: number; reason: string };
}

export type Span =
  | {
      /** Seconds to fly. */
      seconds: number;
      /** What ends the run there, as one sentence. */
      reason: string;
      /** True when the end is an event of the flight, which asking for more time does not move. */
      terminal: boolean;
    }
  | { notKnown: string };

/** The seconds one turn of an orbit with this semi-major axis takes about a body of this `mu`. */
const periodOf = (sma: number, mu: number) =>
  2 * Math.PI * Math.sqrt(sma ** 3 / mu);

/** The seconds the run goes on past the burn, and what ends them, or `undefined` where nothing states an end. */
function restOf({
  orbit,
  baseUt,
  resting,
  rotationPeriod,
}: Pick<SpanReadings, "orbit" | "baseUt" | "resting" | "rotationPeriod">):
  | { seconds: number; reason: string }
  | undefined {
  if (resting) {
    return rotationPeriod !== undefined && Number.isFinite(rotationPeriod)
      ? { seconds: rotationPeriod, reason: "one turn of the body" }
      : undefined;
  }
  const sma = num(orbit.sma);
  const ecc = num(orbit.ecc);
  const mu = num(orbit.mu);
  if (
    sma !== undefined &&
    ecc !== undefined &&
    mu !== undefined &&
    ecc < 1 &&
    sma > 0
  )
    return { seconds: periodOf(sma, mu), reason: "one orbit ahead" };
  const next = orbit.patches?.[1];
  const exit = num(next?.startUt);
  const nextPeriod = num(next?.period);
  if (exit !== undefined && nextPeriod !== undefined)
    return {
      seconds: exit - baseUt + nextPeriod,
      reason:
        "the craft leaves this body's influence and goes one orbit of the next",
    };
  const until = num(orbit.horizon?.untilUt);
  return until === undefined
    ? undefined
    : {
        seconds: until - baseUt,
        reason: "the provider's stated end of the path",
      };
}

/**
 * How far ahead the live run flies, worked out from the readings and from
 * nothing chosen: the burn the throttle held would give the stages that
 * remain, then one turn of the orbit it leaves (or of the body, for a craft at
 * rest), or the provider's stated end for an orbit that does not close. A
 * command the run cannot apply cuts it short where it arrives.
 */
export function spanOf({
  orbit,
  baseUt,
  throttle,
  stages,
  resting,
  rotationPeriod,
  capAt,
}: SpanReadings): Span {
  let burn = 0;
  if (throttle > 0) {
    const times = stages.map((s) => num(s.burnTime));
    if (times.some((t) => t === undefined))
      return { notKnown: "how long the stages burn is not read" };
    burn = (times as number[]).reduce((sum, t) => sum + t, 0) / throttle;
  }

  const sma = num(orbit.sma);
  const ecc = num(orbit.ecc);
  const mu = num(orbit.mu);
  const after = restOf({ orbit, baseUt, resting, rotationPeriod });
  if (!after)
    return {
      notKnown:
        "the orbit does not close and neither the next body's orbit nor an end of the path is stated",
    };

  const seconds = burn + after.seconds;
  const reason =
    burn > 0
      ? `the stages burn out and the craft goes ${after.reason}`
      : after.reason;
  if (capAt && capAt.t < seconds)
    return {
      seconds: Math.max(0, capAt.t),
      reason: capAt.reason,
      terminal: false,
    };
  return { seconds, reason, terminal: false };
}
