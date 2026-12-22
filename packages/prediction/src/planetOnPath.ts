import {
  type BodyTransferPlan,
  burnFrom,
  type StateLike,
  velocityAfterBurn,
} from "./bodyTransfer";
import type { State } from "./conic";
import { type Encounter, encounterOn, signedPeriapsis } from "./encounter";
import {
  add,
  cross,
  dot,
  length,
  normalize,
  scale,
  sub,
  type Vec3,
  ZERO,
} from "./math";
import { energyAt, speedAtEnergy } from "./pilot/aimBurn";
import { type CoastReader, closestAfter, readThrough } from "./transfer";

/** Metres the periapsis is brought to within, and the most paths tried in doing so. */
const WITHIN = 50;
const TRIES = 24;
/** The burn, in m/s, tried each way to see how the arrival moves, and the most one try changes it by. */
const NUDGE = 0.01;
const MOST = 50;
/** The share of a miss a try has to leave behind for the way the arrival moves to be read again. */
const STALLED = 0.5;
/** The crossing times of the target's sphere a pass is looked for within. */
const CROSSINGS = 3;
/** Seconds the burn is placed to within. */
const SAME_PLACE = 1e-3;

/** What a transfer between planets is aimed at. */
export interface PlanetAim {
  name: string;
  mu: number;
  radius: number;
  soi: number;
  /**
   * Where the target is about the body it orbits, at the arrival, for a craft
   * that passes on the side facing that body. Absent for one that passes
   * clockwise seen from the pole.
   */
  place?: Vec3;
  periapsisAltitude: number;
}

/**
 * The time nearest `from` at which a craft in orbit is in the direction of
 * `place`, along a path read by `along`.
 */
export function whenFacing(
  place: Vec3,
  along: (at: number) => State,
  from: number,
): number {
  let at = from;
  for (let n = 0; n < TRIES; n++) {
    const { pos, vel } = along(at);
    const turning = cross(pos, vel);
    const ahead = Math.atan2(
      dot(normalize(turning), cross(pos, place)),
      dot(pos, place),
    );
    const step = (ahead * dot(pos, pos)) / length(turning);
    at += step;
    if (Math.abs(step) < SAME_PLACE) break;
  }
  return at;
}

type Arrival =
  | { kind: "pass"; entry: Encounter; low: Encounter }
  | { kind: "wide"; miss: Vec3 };

/**
 * The burn a search on analytic paths found to reach a planet or a moon, aimed
 * again on the path really flown, with the arrival that path has.
 * `searched` is the craft where the search lit the burn and `lit` where it
 * really is at `burnUt`. `coast` reads the path from the body it leaves about
 * the target, and `near` one from the target about it. `undefined` where no
 * burn tried passes at the height asked for.
 */
export async function aimedAcross(
  from: string,
  searched: StateLike,
  lit: State,
  burnUt: number,
  plan: BodyTransferPlan,
  target: PlanetAim,
  coast: CoastReader,
  near: CoastReader,
): Promise<BodyTransferPlan | undefined> {
  const craft: StateLike = { position: lit.pos, velocity: lit.vel };
  const flight = plan.arrivalUt - burnUt;
  const until = plan.arrivalUt + flight / 4;
  const pathOf = (vel: Vec3, to: number) =>
    coast(from, { pos: lit.pos, vel }, burnUt, to);
  const arrive = async (vel: Vec3): Promise<Arrival | undefined> => {
    const path = await pathOf(vel, until);
    const entry = encounterOn(
      { soi: target.soi, state: () => ({ pos: ZERO, vel: ZERO }) },
      path,
      burnUt,
      until - burnUt,
    );
    if (!entry) return { kind: "wide", miss: path(plan.arrivalUt).pos };
    /* The long path's answers are hours apart, so the pass is read off one asked for from the edge of the sphere. */
    const { pos, vel: speed } = entry.state;
    const out = entry.t + (CROSSINGS * length(pos)) / length(speed);
    const pass = await near(target.name, entry.state, entry.t, out, true);
    const low = await readThrough(pass, (along) =>
      closestAfter(entry, along, out, () => along.end?.()),
    );
    return low && { kind: "pass", entry, low };
  };
  /* How far the craft is from where it should cross the target's sphere, and the way it is crossing. */
  const offBy = (a: Arrival): { off: Vec3; along?: Vec3 } => {
    if (a.kind === "wide") return { off: a.miss };
    const { pos, vel } = a.entry.state;
    const speed = length(vel);
    const along = normalize(vel);
    const across = (v: Vec3) => sub(v, scale(along, dot(v, along)));
    const energy = energyAt(speed, length(pos), target.mu);
    /* The conic of the crossing turns at a slightly different height from the path, and is aimed that much off. */
    const conicLow = Math.abs(signedPeriapsis(a.entry, target.mu));
    const goal = Math.max(
      1,
      target.radius +
        target.periapsisAltitude +
        conicLow -
        length(a.low.state.pos),
    );
    const wanted = scale(
      normalize(
        across(
          target.place ? scale(target.place, -1) : cross([0, 0, 1], along),
        ),
      ),
      (goal * speedAtEnergy(energy, goal, target.mu)) / speed,
    );
    return { off: sub(across(pos), wanted), along };
  };

  let vel = velocityAfterBurn(searched, plan);
  let moves: [Vec3, Vec3, Vec3] | undefined;
  let last = Number.POSITIVE_INFINITY;
  for (let n = 0; n < TRIES; n++) {
    const now = await arrive(vel);
    if (!now) return undefined;
    if (now.kind === "pass") {
      const altitude = length(now.low.state.pos) - target.radius;
      if (Math.abs(altitude - target.periapsisAltitude) < WITHIN)
        return {
          ...burnFrom(burnUt, craft, sub(vel, craft.velocity)),
          transferTime: now.low.t - burnUt,
          arrivalUt: now.low.t,
          periapsisAltitude: altitude,
        };
    }
    const { off, along } = offBy(now);
    const miss = length(off);
    if (!moves || miss > last * STALLED) {
      /* Read short of the target, whose own pull bends paths that pass it closely apart. */
      const at = now.kind === "pass" ? now.entry.t : plan.arrivalUt;
      const here = (await pathOf(vel, at))(at).pos;
      const nudged = await Promise.all(
        (
          [
            [NUDGE, 0, 0],
            [0, NUDGE, 0],
            [0, 0, NUDGE],
          ] as Vec3[]
        ).map(async (by) => {
          const there = (await pathOf(add(vel, by), at))(at).pos;
          return scale(sub(there, here), 1 / NUDGE);
        }),
      );
      moves = [nudged[0], nudged[1], nudged[2]];
    }
    last = miss;
    const change = burnTo(moves, scale(off, -1), along);
    if (!change) return undefined;
    vel = add(vel, scale(change, Math.min(1, MOST / length(change))));
  }
  return undefined;
}

/**
 * The least change of velocity that moves an arrival by `by`, with `moves` how
 * far a metre a second along each axis moves it. Where the craft is crossing
 * along `free`, how far along that way it arrives is left open.
 */
function burnTo(
  moves: readonly [Vec3, Vec3, Vec3],
  by: Vec3,
  free?: Vec3,
): Vec3 | undefined {
  const [a, b, c] = moves;
  const det = dot(a, cross(b, c));
  if (det === 0) return undefined;
  const solve = (v: Vec3): Vec3 => [
    dot(v, cross(b, c)) / det,
    dot(a, cross(v, c)) / det,
    dot(a, cross(b, v)) / det,
  ];
  const straight = solve(by);
  if (!free) return straight;
  const slack = solve(free);
  return sub(straight, scale(slack, dot(straight, slack) / dot(slack, slack)));
}
