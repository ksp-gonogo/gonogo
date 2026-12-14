import type { PredictedSample, Vec3 } from "@ksp-gonogo/prediction";
import type { TerrainSource } from "../planning/planningRun";

/**
 * The height of the ground under a run at instants along it: `t` in seconds
 * on the run's own clock, ascending, and `height` in metres above sea level,
 * with `undefined` where the game gave none.
 */
export interface GroundUnder {
  readonly t: readonly number[];
  readonly height: readonly (number | undefined)[];
}

/** What a track is worked from of each sample of a run. */
export type TrackSample = Pick<PredictedSample, "t" | "body" | "state"> & {
  flight: Pick<PredictedSample["flight"], "longitude">;
};

/** A place a run passes over, or no place where the run changes body between the samples either side. */
export interface TrackPlace {
  t: number;
  body?: string;
  latitude?: number;
  longitude?: number;
}

/** The most places the ground is asked at along one run, which is what the game answers in one call. */
export const MOST_TRACK_PLACES = 256;

/** The least seconds between two places of a track. */
const TRACK_SPACING = 1;

const DEG = Math.PI / 180;

/** `angle` in degrees, brought into the half turn either side of zero. */
const wrapped = (angle: number) => ((((angle + 180) % 360) + 360) % 360) - 180;

/**
 * How far the body's prime meridian has turned at a sample, in degrees: the
 * angle of the craft's place about the body's axis less the longitude the run
 * gives it there. The run's axes have the body's north along +Z.
 */
const meridianAt = (sample: TrackSample) =>
  Math.atan2(sample.state.position[1], sample.state.position[0]) / DEG -
  sample.flight.longitude;

/** The place `part` of the way from `a` to `b`, on the cubic through their places and velocities. */
function placeBetween(a: TrackSample, b: TrackSample, part: number): Vec3 {
  const dt = b.t - a.t;
  const p2 = part * part;
  const p3 = p2 * part;
  const h00 = 2 * p3 - 3 * p2 + 1;
  const h10 = p3 - 2 * p2 + part;
  const h01 = -2 * p3 + 3 * p2;
  const h11 = p3 - p2;
  const at = (i: 0 | 1 | 2) =>
    h00 * a.state.position[i] +
    h10 * dt * a.state.velocity[i] +
    h01 * b.state.position[i] +
    h11 * dt * b.state.velocity[i];
  return [at(0), at(1), at(2)];
}

/**
 * The places a run passes over, a second apart, or further apart where the
 * run is longer than {@link MOST_TRACK_PLACES} seconds, so that there are
 * never more than that many. Each place is worked from where the craft is
 * between two samples and how far the body has turned by then, so a track
 * over a pole or across the 180 degree line is the ground the craft is over.
 */
export function trackOf(
  samples: readonly TrackSample[],
  most = MOST_TRACK_PLACES,
): TrackPlace[] {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last) return [];
  const length = last.t - first.t;
  const count = Math.min(most, Math.floor(length / TRACK_SPACING) + 1);
  const step = count > 1 ? length / (count - 1) : 0;
  const places: TrackPlace[] = [];
  let k = 0;
  for (let n = 0; n < count; n++) {
    const t = n === count - 1 ? last.t : first.t + n * step;
    while (k + 2 < samples.length && samples[k + 1].t <= t) k++;
    const a = samples[k];
    const b = samples[k + 1] ?? a;
    const dt = b.t - a.t;
    const part = dt > 0 ? Math.min(1, Math.max(0, (t - a.t) / dt)) : 0;
    if (a.body !== b.body && part > 0 && part < 1) {
      places.push({ t });
      continue;
    }
    const from = part === 1 ? b : a;
    const position =
      part === 0 || part === 1 ? from.state.position : placeBetween(a, b, part);
    /* The body turns steadily, by less than half a turn between two samples of a run. */
    const meridian =
      part === 0 || part === 1
        ? meridianAt(from)
        : meridianAt(a) + part * wrapped(meridianAt(b) - meridianAt(a));
    const r = Math.hypot(position[0], position[1], position[2]);
    places.push({
      t,
      body: from.body,
      latitude: Math.asin(position[2] / r) / DEG,
      longitude: wrapped(Math.atan2(position[1], position[0]) / DEG - meridian),
    });
  }
  return places;
}

/**
 * The side of a cell of ground whose height is held as one, in degrees. On a
 * body of Kerbin's size it is about 260 metres at the equator, a ninth of what
 * a craft in low orbit passes over in a second.
 */
export const GROUND_CELL = 0.025;

type Place = { latitude: number; longitude: number };

/** The most cells of ground held, over every body. The cells least lately read go first. */
export const MOST_GROUND_CELLS = 100_000;

/** The longest the game is waited on for the ground under a run, in milliseconds. A run is given without it after that. */
export const GROUND_WAIT_MS = 2000;

/**
 * The ground's height at places on a body, each held by the cell of ground it
 * falls in once the game has given it, since the ground does not move. The
 * game is asked only for cells not held, at each cell's middle, so a place
 * reads the height at most half a cell's diagonal away from it. Where the
 * game has to be asked at all, the one call is filled up to
 * {@link MOST_TRACK_PLACES} cells with those of `near` not held, in the order
 * given, so ground that will be passed over again is held by then.
 *
 * The game is waited on for `waitMs` at most. Once an answer has come later
 * than that, no call waits and one ask at a time is left with the game, until
 * it answers again.
 */
export function heldGround(
  most = MOST_GROUND_CELLS,
  waitMs = GROUND_WAIT_MS,
): (
  source: TerrainSource,
  body: string,
  places: readonly Place[],
  near?: readonly Place[],
) => Promise<(number | undefined)[]> {
  const held = new Map<string, number>();
  /* A run a chart is waiting on is held up by this ask, so a game that is slow to answer is not waited on twice. */
  let late = false;
  let asking = 0;
  const across = Math.round(360 / GROUND_CELL);
  const up = Math.round(90 / GROUND_CELL);
  const cellOf = (place: Place) => {
    const i = Math.max(
      -up,
      Math.min(up, Math.round(place.latitude / GROUND_CELL)),
    );
    /* Every longitude is the same place at a pole. */
    const j =
      Math.abs(i) === up
        ? 0
        : ((Math.round(place.longitude / GROUND_CELL) % across) + across) %
          across;
    return { i, j };
  };
  return async (source, body, places, near = []) => {
    const keyOf = (place: Place) => {
      const { i, j } = cellOf(place);
      return `${body}\0${i}\0${j}`;
    };
    const keys = places.map(keyOf);
    const missing = new Map<string, Place>();
    const want = (place: Place) => {
      const key = keyOf(place);
      if (held.has(key)) return;
      const { i, j } = cellOf(place);
      missing.set(key, {
        latitude: i * GROUND_CELL,
        longitude: wrapped(j * GROUND_CELL),
      });
    };
    places.forEach(want);
    if (missing.size > 0 && !(late && asking > 0)) {
      for (const place of near) {
        if (missing.size >= MOST_TRACK_PLACES) break;
        want(place);
      }
      const asked = [...missing];
      asking += 1;
      const answered = source
        .heights(
          body,
          asked.map(([, middle]) => middle),
        )
        .catch(() => undefined)
        .then((heights) => {
          asking -= 1;
          late = false;
          if (heights?.length !== asked.length) return;
          asked.forEach(([key], n) => {
            const height = heights[n];
            if (height !== undefined && Number.isFinite(height))
              held.set(key, height);
          });
        });
      if (!late) {
        let waited: ReturnType<typeof setTimeout> | undefined;
        late = await Promise.race([
          answered.then(() => false),
          new Promise<boolean>((resolve) => {
            waited = setTimeout(() => resolve(true), waitMs);
          }),
        ]);
        clearTimeout(waited);
      }
    }
    const answer = keys.map((key) => {
      const height = held.get(key);
      if (height === undefined) return undefined;
      held.delete(key);
      held.set(key, height);
      return height;
    });
    while (held.size > most) {
      const oldest = held.keys().next().value;
      if (oldest === undefined) break;
      held.delete(oldest);
    }
    return answer;
  };
}

/** The latitude past which the ground between two places of a track is not filled in, since a step of longitude there is no step over the ground. */
const FILL_BELOW_LATITUDE = 85;

/** The places a cell apart on the straight line from `a` to `b`, neither end among them. They choose ground to hold ahead of need and never place the craft. */
function between(a: Place, b: Place): Place[] {
  if (
    Math.abs(a.latitude) > FILL_BELOW_LATITUDE ||
    Math.abs(b.latitude) > FILL_BELOW_LATITUDE
  )
    return [];
  const north = b.latitude - a.latitude;
  const east = wrapped(b.longitude - a.longitude);
  const steps = Math.ceil(
    Math.max(Math.abs(north), Math.abs(east)) / GROUND_CELL,
  );
  return Array.from({ length: Math.max(0, steps - 1) }, (_, k) => ({
    latitude: a.latitude + (north * (k + 1)) / steps,
    longitude: wrapped(a.longitude + (east * (k + 1)) / steps),
  }));
}

/**
 * The ground under a run along its track, from `ground`, or `undefined` where
 * no place of the track has a height, as when the game does not answer in time.
 */
export async function groundAlong(
  samples: readonly TrackSample[],
  source: TerrainSource,
  ground: ReturnType<typeof heldGround>,
): Promise<GroundUnder | undefined> {
  const track = trackOf(samples);
  const height: (number | undefined)[] = track.map(() => undefined);
  const bodies = [...new Set(track.flatMap((p) => (p.body ? [p.body] : [])))];
  const placeOf = (n: number) => ({
    latitude: track[n].latitude ?? 0,
    longitude: track[n].longitude ?? 0,
  });
  const asked = Promise.all(
    bodies.map(async (body) => {
      const at = track.flatMap((p, n) => (p.body === body ? [n] : []));
      const heights = await ground(
        source,
        body,
        at.map(placeOf),
        at.flatMap((n) =>
          track[n + 1]?.body === body
            ? between(placeOf(n), placeOf(n + 1))
            : [],
        ),
      );
      at.forEach((n, i) => {
        height[n] = heights[i];
      });
    }),
  );
  await asked;
  return height.some((h) => h !== undefined)
    ? { t: track.map((p) => p.t), height: [...height] }
    : undefined;
}

/** The ground's height `t` seconds into the run, on the straight line between the two places either side, or `undefined` where either has none or the run's ground does not reach. */
export function groundAt(ground: GroundUnder, t: number): number | undefined {
  const { t: times, height } = ground;
  const last = times.length - 1;
  if (last < 0 || t < times[0] - 1e-9 || t > times[last] + 1e-9)
    return undefined;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const a = height[lo];
  const b = height[hi];
  if (a === undefined || b === undefined) return undefined;
  const dt = times[hi] - times[lo];
  return dt > 0 ? a + ((b - a) * (t - times[lo])) / dt : a;
}
