import { PathSpacing } from "../__generated__/contract";
import { PerfBudget } from "../perf/PerfBudget";
import type { ReckoningDecline } from "../reading";
import { BODY_EPHEMERIS } from "./body-ephemeris";
import { systemPosesFrom } from "./body-pose";
import type { CelestialFacts } from "./celestial-facts";
import {
  horizonUtOf,
  type OrbitElements,
  type PropagationHorizonLike,
} from "./kepler";
import {
  type ArcFarEnd,
  arcSpan,
  type TrajectoryArcAnswer,
  TrajectoryFrameKindLike,
  type TrajectoryPoint,
} from "./orbit-trajectory";
import type { CoastAnswer, CoastAsk } from "./path-source";
import { NO_PATH_SOURCE } from "./provider-declines";
import { type SystemInstant, systemInstantOf } from "./reference-frame";
import { seedAtEpoch } from "./state-at-epoch";

/** How much more than the drawn arc is asked for, so the next ask waits until the view has moved on by a quarter of it. */
const ASK_AHEAD = 1.25;

const DEFAULT_ARC_SAMPLES = 128;

/**
 * Orbit-curve paths asked of the provider per second. Each drawn curve asks once
 * for a quarter-revolution of view time, or once a second while the orbit moves
 * under thrust; a handful of curves on screen is a few a second.
 */
export const ORBIT_ARC_ASKS = new PerfBudget({
  name: "Orbit curve provider path asks/sec",
  threshold: 10,
  windowMs: 1000,
  unit: "asks",
});

/** What the provider answered for one orbit's curve. */
export type AnsweredArc =
  | {
      kind: "path";
      key: string;
      centreBodyIndex: number;
      points: readonly TrajectoryPoint[];
      fromUt: number;
      toUt: number;
    }
  | { kind: "declined"; key: string; declined: ReckoningDecline };

/** The ask for an orbit's curve, and the key its answer is held under. */
export interface ArcAsk {
  key: string;
  ask: CoastAsk;
}

export const NO_ARC: ReckoningDecline = {
  reason: "model-inapplicable",
  note: "The trajectory could not be sampled.",
};

/**
 * Which curve an orbit is, so the epoch moving on along the same conic asks
 * nothing new: the shape, the body and where the conic stands at UT 0.
 */
export function arcKey(
  elements: OrbitElements,
  centreBodyIndex: number,
): string {
  const size = Math.abs(elements.sma);
  const meanMotion = Math.sqrt(elements.mu / (size * size * size));
  const atZero = elements.meanAnomalyAtEpoch - meanMotion * elements.epoch;
  const phase =
    elements.ecc > 1
      ? atZero
      : ((atZero % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return [
    centreBodyIndex,
    elements.sma,
    elements.ecc,
    elements.inc,
    elements.lan,
    elements.argPe,
    elements.mu,
    phase.toPrecision(6),
  ].join("|");
}

/**
 * The ask for the curve drawn from `viewUt`: the craft at its elements' own
 * epoch, carried by the provider's analytic answer a little past the arc the
 * drawing needs, with its points spread evenly along the orbit. Null when
 * there is no arc to draw or no body to ask about.
 */
export function arcAsk(
  elements: OrbitElements,
  horizon: PropagationHorizonLike | undefined,
  viewUt: number,
  samples: number | undefined,
  centreBodyIndex: number | undefined,
): ArcAsk | null {
  if (centreBodyIndex === undefined) return null;
  const span = arcSpan(elements, horizon, viewUt);
  const seed = seedAtEpoch(elements);
  if (span === null || seed === null) return null;
  const fromUt = Math.max(viewUt, seed.ut);
  const horizonUt = horizon === undefined ? undefined : horizonUtOf(horizon);
  const toUt = Math.min(
    viewUt + (span.toUt - viewUt) * ASK_AHEAD,
    horizonUt ?? Number.POSITIVE_INFINITY,
  );
  if (!(toUt > fromUt)) return null;
  const count = Math.max(2, Math.floor(samples ?? DEFAULT_ARC_SAMPLES));
  return {
    key: arcKey(elements, centreBodyIndex),
    ask: {
      bodyIndex: centreBodyIndex,
      mu: elements.mu,
      ut: seed.ut,
      toUt,
      fromUt: fromUt > seed.ut ? fromUt : undefined,
      pos: seed.pos,
      vel: seed.vel,
      maxPoints: Math.ceil(count * ASK_AHEAD),
      analytic: true,
      spacing: PathSpacing.EvenAnomaly,
    },
  };
}

/** The provider's answer to an {@link arcAsk}, held under its key. */
export function answeredArc(
  key: string,
  answer: CoastAnswer | undefined,
): AnsweredArc {
  if (answer === undefined)
    return { kind: "declined", key, declined: NO_PATH_SOURCE };
  if (answer.kind === "refused") {
    return {
      kind: "declined",
      key,
      declined: {
        reason: "model-inapplicable",
        resolvesByWaiting: answer.stillWorking ? true : undefined,
        note: answer.refusal,
      },
    };
  }
  const points = answer.states.map((s) => ({
    x: s.pos[0],
    y: s.pos[1],
    z: s.pos[2],
    ut: s.ut,
  }));
  if (points.length < 2) return { kind: "declined", key, declined: NO_ARC };
  return {
    kind: "path",
    key,
    centreBodyIndex: answer.centreBodyIndex,
    points,
    fromUt: points[0].ut,
    toUt: points[points.length - 1].ut,
  };
}

/**
 * The arc from `viewUt` to `span`'s end, cut from a held answer: from the last
 * answered point at or before `viewUt` to the first at or past the end, so the
 * curve meets the craft and closes its revolution without anything drawn
 * between answered points but the straight segments the drawing makes anyway.
 * Null when the answer does not reach either end.
 */
export function arcFromAnswer(
  held: Extract<AnsweredArc, { kind: "path" }>,
  viewUt: number,
  span: { toUt: number; farEnd: ArcFarEnd },
): TrajectoryArcAnswer | null {
  const { points } = held;
  if (held.fromUt > viewUt) return null;
  let first = 0;
  while (first + 1 < points.length && points[first + 1].ut <= viewUt) first++;
  let last = first;
  while (last < points.length - 1 && points[last].ut < span.toUt) last++;
  if (points[last].ut < span.toUt && span.farEnd === "revolution") return null;
  const cut = points.slice(first, last + 1);
  if (cut.length < 2) return null;
  return {
    shape: "arc",
    points: cut,
    fromUt: viewUt,
    toUt: span.toUt,
    frame: {
      kind: TrajectoryFrameKindLike.BodyCentredInertial,
      centreBodyIndex: held.centreBodyIndex,
      lengthsPulsate: false,
    },
    farEnd: span.farEnd,
  };
}

/**
 * What a held answer still draws from `viewUt` when it no longer reaches
 * `span`'s end: its points from the last at or before `viewUt` to its own last,
 * ending where the answer ends and saying so with the `horizon` far end. Null
 * when the answer starts after `viewUt` or has fewer than two points from
 * there. Only the answered points are drawn, never a point between or past
 * them.
 */
export function arcHeldTo(
  held: Extract<AnsweredArc, { kind: "path" }>,
  viewUt: number,
  span: { toUt: number },
): TrajectoryArcAnswer | null {
  const { points } = held;
  if (held.fromUt > viewUt) return null;
  let first = 0;
  while (first + 1 < points.length && points[first + 1].ut <= viewUt) first++;
  const cut = points.slice(first);
  if (cut.length < 2) return null;
  return {
    shape: "arc",
    points: cut,
    fromUt: viewUt,
    toUt: Math.min(span.toUt, cut[cut.length - 1].ut),
    frame: {
      kind: TrajectoryFrameKindLike.BodyCentredInertial,
      centreBodyIndex: held.centreBodyIndex,
      lengthsPulsate: false,
    },
    farEnd: "horizon",
  };
}

/** The bodies' places at `ut`, from the propagation provider's answers. */
export function providerSystemAt(
  facts: CelestialFacts,
  ut: number,
): SystemInstant {
  return systemInstantOf(
    facts,
    systemPosesFrom(facts, BODY_EPHEMERIS, ut, null),
  );
}
