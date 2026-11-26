import { PerfBudget } from "@ksp-gonogo/core";
import {
  type OrbitPatch,
  orbitsBySentence,
  type ReckoningDecline,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type BodyPlace,
  type CelestialBody,
  type CoastAnswer,
  type CoastAsk,
  mag,
  type PathSource,
  type PathState,
  stateAtEpoch,
  type TrackSample,
  type TrajectoryPoint,
  wrap180,
} from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * A path as the pieces between its crossings of the antimeridian. Longitudes
 * are held in plus and minus 180 degrees, so a path that crosses it jumps by
 * nearly 360 degrees between two points, and a line drawn through both spans
 * the whole map. A piece of one point draws nothing and is dropped.
 */
export function splitAtAntimeridian<P extends { lon: number }>(
  path: readonly P[],
): P[][] {
  const pieces: P[][] = [];
  let piece: P[] = [];
  for (const point of path) {
    const last = piece[piece.length - 1];
    if (last !== undefined && Math.abs(point.lon - last.lon) > 180) {
      pieces.push(piece);
      piece = [];
    }
    piece.push(point);
  }
  pieces.push(piece);
  return pieces.filter((p) => p.length > 1);
}

/**
 * A path already placed on the map as the pieces between its jumps across the
 * map. The map repeats east and west every `period` pixels and places each
 * point in the repeat nearest the middle of the view, so two points a few
 * degrees apart on either side of the meridian opposite the view's middle land
 * a whole map apart, and a line drawn between them spans the map. A piece of
 * one point draws nothing and is dropped.
 */
export function splitAtSeam<P extends { x: number }>(
  points: readonly P[],
  period: number,
): P[][] {
  const pieces: P[][] = [];
  let piece: P[] = [];
  for (const point of points) {
    const last = piece[piece.length - 1];
    if (last !== undefined && Math.abs(point.x - last.x) > period / 2) {
      pieces.push(piece);
      piece = [];
    }
    piece.push(point);
  }
  pieces.push(piece);
  return pieces.filter((p) => p.length > 1);
}

/**
 * The other runs, each whole, in the pieces between its crossings of
 * the antimeridian, with how many runs are drawn. A run that crosses is several
 * pieces and still one run, which is the count each line's faintness is set by.
 */
export function drawnRuns<P extends { lon: number }>(
  runs: readonly { path: readonly P[] }[],
): { pieces: P[][]; count: number } {
  const flown = runs.map((run) => run.path).filter((path) => path.length > 1);
  return { pieces: flown.flatMap(splitAtAntimeridian), count: flown.length };
}

/** The most points one track is asked for, the same ceiling the patch walk kept. */
export const TRACK_POINTS = 500;

/**
 * Ground Track asks the provider for the track ahead and each planned burn's
 * track together, then for the body's turning at every point, as one round. A
 * round goes out when the craft's patches or burns change or the view time
 * nears the end of what was answered, and never more than once a second.
 */
export const GROUND_TRACK_PATH_ASKS = new PerfBudget({
  name: "Ground Track provider path asks/sec",
  threshold: 4,
  windowMs: 1000,
  unit: "asks",
});

export const trackNoSource = (): ReckoningDecline => ({
  reason: "input-absent",
  input: "system.trajectory.fromState",
  note: "Nothing is set to work out where the craft goes.",
});

export const trackUnturned = (): ReckoningDecline => ({
  reason: "model-inapplicable",
  note: `${orbitsBySentence()} does not say how this body turns.`,
});

/** The provider's words for a path or a body it did not answer. */
export function refusedTrack(
  refusal: string,
  stillWorking: boolean | undefined,
): ReckoningDecline {
  return {
    reason: "model-inapplicable",
    resolvesByWaiting: stillWorking ? true : undefined,
    note: refusal,
  };
}

/**
 * The ask for the track a patch flies over its body from `fromUt` to `toUt`:
 * the craft at the patch's own epoch, carried by the provider. Null when the
 * patch places the craft nowhere finite or the window is empty.
 */
export function trackAsk(
  patch: OrbitPatch,
  fromUt: number,
  toUt: number,
  analytic: boolean,
): CoastAsk | null {
  const bodyIndex = patch.referenceBodyIndex;
  if (bodyIndex == null || patch.mu == null) return null;
  const mu = mag(patch.mu);
  const seed = stateAtEpoch({
    sma: mag(patch.sma),
    ecc: mag(patch.ecc),
    inc: mag(patch.inc),
    lan: patch.lan == null ? 0 : mag(patch.lan),
    argPe: patch.argPe == null ? 0 : mag(patch.argPe),
    meanAnomalyAtEpoch:
      patch.meanAnomalyAtEpoch == null ? 0 : mag(patch.meanAnomalyAtEpoch),
    epoch: mag(patch.epoch),
    mu,
  });
  if (seed === null) return null;
  const from = Math.max(fromUt, seed.ut);
  if (!(toUt > from)) return null;
  return {
    bodyIndex,
    mu,
    ut: seed.ut,
    toUt,
    fromUt: from > seed.ut ? from : undefined,
    pos: seed.pos,
    vel: seed.vel,
    maxPoints: TRACK_POINTS,
    analytic,
  };
}

/**
 * Which body-centred track a patch is, so the same conic moving on in time
 * asks nothing new.
 */
export function patchKey(patch: OrbitPatch): string {
  return [
    patch.referenceBodyIndex,
    mag(patch.sma),
    mag(patch.ecc),
    mag(patch.inc),
    patch.lan == null ? null : mag(patch.lan),
    patch.argPe == null ? null : mag(patch.argPe),
    patch.meanAnomalyAtEpoch == null ? null : mag(patch.meanAnomalyAtEpoch),
    mag(patch.epoch),
  ].join("|");
}

/** The states of a provider's answer, or the decline it gives instead. */
export function answeredStates(
  answer: CoastAnswer | undefined,
): readonly PathState[] | ReckoningDecline {
  if (answer === undefined) return trackNoSource();
  if (answer.kind === "refused")
    return refusedTrack(answer.refusal, answer.stillWorking);
  return answer.states;
}

/** A drawn arc's points as the states a track is turned from. */
export function statesOfArc(
  points: readonly TrajectoryPoint[],
): readonly PathState[] {
  return points.map((p) => ({
    ut: p.ut,
    pos: [p.x, p.y, p.z],
    vel: [0, 0, 0],
  }));
}

/** Turns `v` by the inverse of `q`, carrying a direction in the answer's axes into the body's own. */
function intoBody(
  q: readonly [number, number, number, number],
  v: readonly [number, number, number],
): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const ux = -qx;
  const uy = -qy;
  const uz = -qz;
  const tx = 2 * (uy * v[2] - uz * v[1]);
  const ty = 2 * (uz * v[0] - ux * v[2]);
  const tz = 2 * (ux * v[1] - uy * v[0]);
  return [
    v[0] + qw * tx + (uy * tz - uz * ty),
    v[1] + qw * ty + (uz * tx - ux * tz),
    v[2] + qw * tz + (ux * ty - uy * tx),
  ];
}

/**
 * The ground points under a craft's states, from the body's turning at the
 * same instants: latitude and longitude in degrees, east positive, and the
 * height above the body's mean radius in metres. Null when any state has no
 * turning to place it by.
 */
export function groundPointsOf(
  states: readonly PathState[],
  turns: readonly BodyPlace[],
  radius: number,
): TrackSample[] | null {
  if (turns.length !== states.length) return null;
  const samples: TrackSample[] = [];
  for (let i = 0; i < states.length; i++) {
    const q = turns[i].orientation;
    if (q == null) return null;
    const [x, y, z] = intoBody(q, states[i].pos);
    const r = Math.hypot(x, y, z);
    if (!(r > 0)) return null;
    samples.push({
      ut: states[i].ut,
      lat: (Math.asin(z / r) * 180) / Math.PI,
      lon: wrap180((Math.atan2(y, x) * 180) / Math.PI),
      alt: r - radius,
      patchIndex: 0,
    });
  }
  return samples;
}

/**
 * The body's turning at each of `uts`, from the provider, or its decline. The
 * body is asked about itself, since only its turning is wanted.
 */
export async function turnsAt(
  source: PathSource,
  body: CelestialBody,
  listed: Parameters<PathSource["bodies"]>[1],
  uts: readonly number[],
): Promise<readonly BodyPlace[] | ReckoningDecline> {
  const answer = await source.bodies(
    {
      bodyIndex: body.index,
      centreBodyIndex: body.index,
      uts,
      answer: "analytic",
    },
    listed,
  );
  if (answer.kind === "refused")
    return refusedTrack(answer.refusal, answer.stillWorking);
  return answer.states;
}
