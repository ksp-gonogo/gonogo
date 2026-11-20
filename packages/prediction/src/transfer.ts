import {
  elementsFromState,
  type OrbitElements,
} from "@ksp-gonogo/sitrep-sdk/maths";
import {
  periapsisRadius,
  type SolarSystem,
  type State,
  stateOn,
  timeToPeriapsis,
} from "./conic";
import {
  add,
  cross,
  dot,
  length,
  normalize,
  scale,
  sub,
  type Vec3,
} from "./math";

/** Where a coasting craft enters a body's sphere of influence: when, and its state about that body there. */
export interface Encounter {
  t: number;
  state: State;
}

const conicOf = (s: State, mu: number, t: number): OrbitElements =>
  elementsFromState({ position: s.pos, velocity: s.vel }, mu, t);

/**
 * When a craft coasting about `from` from state `s` at run time `t` first
 * enters `target`'s sphere of influence, looking no further than `within`
 * seconds ahead. The target orbits `from`.
 */
export function findEncounter(
  system: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  within: number,
): Encounter | undefined {
  const soi = system.body(target)?.soi;
  const mu = system.body(from)?.mu;
  if (!soi || !mu) return undefined;
  const path = system.path(s, from, t, within);
  const gap = (at: number) => {
    const craft = path(at);
    const body = system.stateAbout(target, at);
    if (!body) return undefined;
    return {
      distance: length(sub(craft.pos, body.pos)),
      closing: length(sub(craft.vel, body.vel)),
    };
  };
  let at = t;
  let before = t;
  for (let steps = 0; steps < 5_000 && at <= t + within; steps++) {
    const g = gap(at);
    if (!g) return undefined;
    if (g.distance < soi) {
      /* Narrows the crossing down to a tenth of a second between the last time outside and the first inside. */
      let lo = before;
      let hi = at;
      while (hi - lo > 0.1) {
        const mid = (lo + hi) / 2;
        if ((gap(mid)?.distance ?? Number.POSITIVE_INFINITY) < soi) hi = mid;
        else lo = mid;
      }
      const craft = path(hi);
      const body = system.stateAbout(target, hi);
      if (!body) return undefined;
      return {
        t: hi,
        state: { pos: sub(craft.pos, body.pos), vel: sub(craft.vel, body.vel) },
      };
    }
    before = at;
    /* A step the craft cannot close the gap in, even at twice its present closing speed. */
    at += Math.max(5, (g.distance - soi) / (2 * g.closing + 100));
  }
  return undefined;
}

/**
 * The periapsis radius of an encounter, negative where the craft passes the
 * body clockwise seen from the pole: zero is a path through the body's
 * centre, and the value moves smoothly from one side to the other.
 */
export function signedPeriapsis(e: Encounter, mu: number): number {
  const turn = cross(e.state.pos, e.state.vel)[2];
  return periapsisRadius(e.state, mu) * (turn >= 0 ? 1 : -1);
}

/** A burn along the craft's path that sends it from its orbit to a body that orbits the same parent. */
export interface TransferPlan {
  /** The run time the burn is centred on. */
  at: number;
  /** The radius of the apoapsis the burn raises the orbit to, in metres. */
  apoapsis: number;
  /** The burn's Δv, in m/s, as if it were instant. */
  dv: number;
  /** The run time of the periapsis at the target the burn leads to. */
  arrivalAt: number;
  /** The height of that periapsis above the target's datum, in metres. */
  arrivalPeriapsis: number;
}

/**
 * The prograde burn that takes a craft on a near-circular orbit about `from`
 * up to `target`'s orbit, timed so that it passes `target` at
 * `arrivalAltitude` above its datum, anticlockwise seen from the pole as a
 * craft that goes on to orbit it does. The craft's apoapsis is raised to the
 * target's distance, as in a Hohmann transfer, and the departure is moved
 * within one turn of the two around each other until the encounter's
 * periapsis is the one asked for. The burn is reckoned as instant, and on
 * patched conics whatever gravity the flight is flown under. Answers
 * `undefined` when no departure in that turn meets the target at all.
 */
export function planTransfer(
  pulled: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  arrivalAltitude: number,
  /** The soonest the burn can be centred on, as run time. */
  earliest: number,
): TransferPlan | undefined {
  /* The departure is a first reckoning, made on patched conics; the correction under way aims on the craft's true path. */
  const system = pulled.patched;
  const mu = system.body(from)?.mu;
  const goal = system.body(target);
  const targetAt = system.stateAbout(target, t);
  if (!mu || !goal || !targetAt) return undefined;
  const orbit = conicOf(s, mu, t);
  const apoapsis = length(targetAt.pos);
  const ownPeriod = 2 * Math.PI * Math.sqrt(Math.abs(orbit.sma) ** 3 / mu);
  const theirPeriod = 2 * Math.PI * Math.sqrt(apoapsis ** 3 / mu);
  const synodic = 1 / Math.abs(1 / ownPeriod - 1 / theirPeriod);
  const transferTime =
    Math.PI * Math.sqrt(((length(s.pos) + apoapsis) / 2) ** 3 / mu);
  const wanted = goal.radius + arrivalAltitude;

  const departAt = (at: number) => {
    const craft = stateOn(orbit, at);
    const r = length(craft.pos);
    const speed = Math.sqrt(mu * (2 / r - 2 / (r + apoapsis)));
    return {
      craft,
      burned: { pos: craft.pos, vel: scale(normalize(craft.vel), speed) },
      dv: speed - length(craft.vel),
    };
  };
  const attempt = (at: number) => {
    const { burned, dv } = departAt(at);
    const e = findEncounter(
      system,
      from,
      burned,
      at,
      target,
      transferTime * 1.5,
    );
    if (!e) return undefined;
    return {
      encounter: e,
      value: signedPeriapsis(e, goal.mu),
      inPlane: inPlanePeriapsis(e, goal.mu),
      dv,
    };
  };
  /*
   * The departure is found on the periapsis the path would have in the
   * target's plane, and then on its true periapsis where that too passes the
   * one wanted. From a parking orbit tilted out of that plane the true
   * periapsis may come nowhere near it on the quick way across, and the plane
   * is put right by a correction once under way.
   */
  const refine = (
    lo: number,
    hi: number,
    of: (a: NonNullable<ReturnType<typeof attempt>>) => number,
  ): number | undefined => {
    let loValue = attempt(lo);
    if (!loValue) return undefined;
    let low = of(loValue) - wanted;
    for (let k = 0; k < 40 && hi - lo > 1e-3; k++) {
      const mid = (lo + hi) / 2;
      const tried = attempt(mid);
      if (!tried) return undefined;
      const v = of(tried) - wanted;
      if (low * v <= 0) hi = mid;
      else {
        lo = mid;
        loValue = tried;
        low = v;
      }
    }
    return hi;
  };

  const STEPS = 240;
  let last: { at: number; value: number; inPlane: number } | undefined;
  for (let i = 0; i <= STEPS; i++) {
    const at = earliest + (synodic * i) / STEPS;
    const tried = attempt(at);
    if (!tried) {
      last = undefined;
      continue;
    }
    if (last && (last.inPlane - wanted) * (tried.inPlane - wanted) <= 0) {
      const trueStraddles = (last.value - wanted) * (tried.value - wanted) <= 0;
      const hi = trueStraddles
        ? refine(last.at, at, (a) => a.value)
        : refine(last.at, at, (a) => a.inPlane);
      if (hi === undefined) return undefined;
      const found = attempt(hi);
      if (!found) return undefined;
      const tPe = timeToPeriapsis(found.encounter.state, goal.mu);
      return {
        at: hi,
        apoapsis,
        dv: found.dv,
        arrivalAt: found.encounter.t + (tPe ?? 0),
        arrivalPeriapsis:
          periapsisRadius(found.encounter.state, goal.mu) - goal.radius,
      };
    }
    last = { at, value: tried.value, inPlane: tried.inPlane };
  }
  return undefined;
}

/**
 * The periapsis radius an encounter would have if its path came in within
 * the target's equatorial plane, from the in-plane part of its aim, signed as
 * {@link signedPeriapsis} is. It moves smoothly through a path aimed at the
 * centre, where the true periapsis of a tilted path jumps from one side to the
 * other.
 */
function inPlanePeriapsis(e: Encounter, mu: number): number {
  const aim = aimOf(e.state, mu);
  if (!aim) return signedPeriapsis(e, mu);
  const b = Math.abs(aim.across);
  return (
    (Math.sqrt(aim.focus * aim.focus + b * b) - aim.focus) *
    Math.sign(aim.across)
  );
}

/**
 * How far the periapsis a coasting craft about `from` reaches at `target` is
 * from `wanted` metres above the target's datum, signed as
 * {@link signedPeriapsis} is, or `undefined` when the craft does not meet the
 * target within `within` seconds.
 */
export function arrivalMiss(
  system: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
): number | undefined {
  const goal = system.body(target);
  if (!goal) return undefined;
  const e = findEncounter(system, from, s, t, target, within);
  if (!e) return undefined;
  /* Under every body's pull the pass is flown on to its closest point, as the parent's pull keeps bending it inside the sphere. */
  const pass = system.nbody ? closestApproach(system, target, e) : e;
  return signedPeriapsis(pass, goal.mu) - (goal.radius + wanted);
}

/**
 * Where an encounter comes closest to the body it enters, flown on from the
 * edge of the sphere of influence under every body's pull: a moment with
 * the craft at its periapsis, so that {@link signedPeriapsis} reads its
 * true height and side.
 */
function closestApproach(
  system: SolarSystem,
  target: string,
  e: Encounter,
): Encounter {
  const mu = system.body(target)?.mu ?? 0;
  const reckoned = timeToPeriapsis(e.state, mu) ?? 0;
  const span = Math.max(600, 2 * reckoned);
  const path = system.path(e.state, target, e.t, span);
  const closing = (at: number) => {
    const s = path(at);
    return dot(s.pos, s.vel) < 0;
  };
  /* The closest point is where the craft stops closing on the body: before it, the radial speed is inward. */
  let lo = e.t;
  let hi = e.t + span;
  if (closing(hi)) return { t: hi, state: path(hi) };
  while (hi - lo > 0.05) {
    const mid = (lo + hi) / 2;
    if (closing(mid)) lo = mid;
    else hi = mid;
  }
  return { t: hi, state: path(hi) };
}

/** The most Δv, in m/s, a correction on the way to a target is looked for within. */
const CORRECTION_MOST = 40;

/**
 * The Δv along the craft's path, in m/s and negative against it, that brings
 * a coasting craft's periapsis at `target` to `wanted` metres above its datum,
 * as if the burn were instant: the smallest that does it within
 * {@link CORRECTION_MOST}, or `undefined` for none.
 */
export function planCorrection(
  system: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
): number | undefined {
  const along = normalize(s.vel);
  const miss = (dv: number) =>
    arrivalMiss(
      system,
      from,
      { pos: s.pos, vel: add(s.vel, scale(along, dv)) },
      t,
      target,
      wanted,
      within,
    );
  /*
   * On patched conics a miss is cheap to work out and the burns are tried a
   * quarter of a m/s apart. Under every body's pull each try is a coast
   * integrated afresh, so the tries double instead, and the halving finds
   * the burn within the bracket all the same.
   */
  const STEP = 0.25;
  const tries = system.nbody
    ? [0.25, 0.5, 1, 2, 4, 8, 16, 32, CORRECTION_MOST]
    : Array.from(
        { length: Math.floor(CORRECTION_MOST / STEP) },
        (_, k) => (k + 1) * STEP,
      );
  const found: number[] = [];
  for (const sign of [1, -1]) {
    let last = miss(0);
    let lastDv = 0;
    for (const size of tries) {
      const dv = sign * size;
      const now = miss(dv);
      if (last !== undefined && now !== undefined && last * now <= 0) {
        let lo = lastDv;
        let hi = dv;
        let loMiss = last;
        for (let i = 0; i < 40; i++) {
          const mid = (lo + hi) / 2;
          const m = miss(mid);
          if (m === undefined) break;
          if (loMiss * m <= 0) hi = mid;
          else {
            lo = mid;
            loMiss = m;
          }
        }
        found.push((lo + hi) / 2);
        break;
      }
      last = now;
      lastDv = dv;
    }
  }
  return found.sort((a, b) => Math.abs(a) - Math.abs(b))[0];
}

/**
 * How far a coasting craft about `from` misses `target`, as the aim of its
 * path where it comes in from far off: across, the in-plane offset from the
 * target's centre against the offset that passes `wanted` metres above the
 * datum anticlockwise seen from the pole, and out, the offset out of the
 * target's equatorial plane. Both are metres, and both move smoothly with any
 * burn. `undefined` when the craft does not meet the target within `within`
 * seconds.
 */
export function arrivalMisses(
  system: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
): { across: number; out: number } | undefined {
  const goal = system.body(target);
  if (!goal) return undefined;
  const e = findEncounter(system, from, s, t, target, within);
  if (!e) return undefined;
  const aim = aimOf(e.state, goal.mu);
  if (!aim) return undefined;
  const radius = goal.radius + wanted;
  return {
    across: aim.across - Math.sqrt(radius * radius + 2 * radius * aim.focus),
    out: aim.out,
  };
}

/** The most m/s one step of {@link planPlaneCorrection} changes the burn by. */
const STEP_MOST = 20;

/**
 * The burn, as m/s along the craft's path and across its orbit's plane
 * (along the plane's normal), that aims a coasting craft to pass `target` at
 * `wanted` metres above its datum within the target's equatorial plane, as
 * {@link arrivalMisses} measures the aim, as if the burn were instant. It
 * starts from no burn and steps toward both by Newton's method, each step
 * measured by trying small burns either way and held to {@link STEP_MOST}.
 * `undefined` when the steps do not settle within a hundred metres across
 * and a kilometre out of the plane.
 */
export function planPlaneCorrection(
  system: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
): { along: number; normal: number } | undefined {
  const along = normalize(s.vel);
  const normal = normalize(cross(s.pos, s.vel));
  const misses = (a: number, n: number) =>
    arrivalMisses(
      system,
      from,
      { pos: s.pos, vel: add(s.vel, add(scale(along, a), scale(normal, n))) },
      t,
      target,
      wanted,
      within,
    );
  let a = 0;
  let n = 0;
  let now = misses(a, n);
  const NUDGE = 0.5;
  for (let i = 0; i < 60 && now; i++) {
    if (Math.abs(now.across) < 100 && Math.abs(now.out) < 1_000)
      return { along: a, normal: n };
    const byA = misses(a + NUDGE, n);
    const byN = misses(a, n + NUDGE);
    if (!byA || !byN) return undefined;
    const j11 = (byA.across - now.across) / NUDGE;
    const j21 = (byA.out - now.out) / NUDGE;
    const j12 = (byN.across - now.across) / NUDGE;
    const j22 = (byN.out - now.out) / NUDGE;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-12) return undefined;
    const da = (-now.across * j22 + now.out * j12) / det;
    const dn = (-now.out * j11 + now.across * j21) / det;
    /*
     * A step is held to a few m/s, so the burn stays the small one near the
     * path the craft is on rather than leaping to another way of meeting the
     * target, and one that loses the encounter is halved until it keeps it.
     */
    let scaleBy = Math.min(1, STEP_MOST / Math.hypot(da, dn));
    let next = misses(a + da, n + dn);
    while (!next && scaleBy > 1 / 64) {
      scaleBy /= 2;
      next = misses(a + da * scaleBy, n + dn * scaleBy);
    }
    if (!next) return undefined;
    a += da * scaleBy;
    n += dn * scaleBy;
    now = next;
  }
  return undefined;
}

/**
 * Where a craft on an open path about a body is aimed, from the path's own
 * figures, so it is the same wherever on the path the craft is read: the
 * offset of the line it comes in along from far off, from the body's centre,
 * split into its part in the body's equatorial plane (positive for a pass
 * anticlockwise seen from the pole) and its part out of it. `focus` is the
 * body's pull over the craft's speed from far off squared, the length the
 * offset and the periapsis are related by. `undefined` on a path that does not
 * open.
 */
function aimOf(
  s: State,
  mu: number,
): { across: number; out: number; focus: number } | undefined {
  const { pos, vel } = s;
  const h = cross(pos, vel);
  const eVec = sub(scale(cross(vel, h), 1 / mu), scale(pos, 1 / length(pos)));
  const ecc = length(eVec);
  const excess = dot(vel, vel) - (2 * mu) / length(pos);
  if (ecc <= 1 || excess <= 0) return undefined;
  const eHat = scale(eVec, 1 / ecc);
  const hHat = normalize(h);
  const incoming = add(
    scale(eHat, 1 / ecc),
    scale(cross(hHat, eHat), Math.sqrt(ecc * ecc - 1) / ecc),
  );
  const offset = scale(cross(incoming, hHat), length(h) / Math.sqrt(excess));
  const sideways = normalize(cross(incoming, [0, 0, 1]));
  const upward = cross(incoming, sideways);
  return {
    across: dot(offset, sideways),
    out: dot(offset, upward),
    focus: mu / excess,
  };
}
