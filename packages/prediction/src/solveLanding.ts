/**
 * The suicide-burn solve, client-side from `vessel.flight`, `vessel.propulsion`, `vessel.orbit` and `trackingStation.bodies`.
 *
 * The descent is flown rather than estimated. The craft's state over the ground is integrated under the body's gravity at its true radius: coasting until the burn, then burning surface-retrograde at full thrust until its whole velocity over the ground is gone. Speed round the body holds the craft up as it does in orbit, so sideways speed costs height only through the time the burn takes to remove it.
 *
 * The surface is the terrain along the path ahead where `terrainAhead` gives it, and otherwise a sphere at the terrain height under the craft. Every speed is over the ground, which turns with the body: `rotation` says how, so a craft heading east falls slower than one heading west. Without it the body is taken not to turn. The model has no drag, so the widget suppresses it on atmospheric bodies.
 *
 * Where other bodies pull on the craft, `fall` gives the propagation provider's own path of the coast and the solve reads the fall from it. The burn is still flown under this body's gravity alone: it lasts a minute or two, over which the others move the craft a few metres.
 *
 * With the active engine's exhaust velocity and burnout mass the craft lightens through the burn, which runs on through `laterStages` as each one empties, so "NO LANDING VECTOR" means no burn the whole craft can make lands safely. Without them the burn holds the deceleration the craft has now.
 */

import type { PredictionThrottleResponse } from "@ksp-gonogo/sitrep-sdk";
import { cross, DEG, dot, length, scale, sub, type Vec3 } from "./math";
import { stateOnCoast } from "./suppliedCoast";
import type { SuppliedCoast } from "./types";
import { nextThrottle, PHYSICS_STEP_SECONDS } from "./ullage";

export type LandingSolutionState =
  | "not-descending"
  | "vacuum-solved"
  | "no-solution";

/** How part of a stage's thrust builds after its engines light. */
export interface ThrustBuildUp {
  /** The share of the stage's full thrust that builds this way, 0 to 1. */
  thrustShare: number;
  /** How the throttle of the engines giving it opens. */
  response: PredictionThrottleResponse;
}

/** A stage that takes over the burn once the one before it is empty. */
export interface LaterStage {
  /** Full thrust, kN. */
  thrust: number;
  /** Craft mass when this stage lights, tonnes, with everything below it dropped. */
  startMass: number;
  /** Craft mass when this stage's fuel runs out, tonnes. */
  burnoutMass: number;
  /** Effective exhaust velocity, m/s. */
  exhaustVelocity: number;
  /** Seconds without thrust between the stage before running dry and this one lighting. */
  pause: number;
  /** How the stage's thrust builds once it lights. Thrust no entry covers, all of it when left out, is taken as full at once. */
  thrustBuildUp?: readonly ThrustBuildUp[] | undefined;
}

/** The terrain under the path the craft is flying, as samples along the ground. */
export interface TerrainAhead {
  /** Distance along the ground from the point that was beneath the craft when the samples were taken, metres, ascending. A sample at or behind the craft is ignored. */
  distances: readonly number[];
  /** Terrain height at each distance above the terrain beneath the craft, metres; negative where the ground falls away. */
  rises: readonly number[];
  /** Seconds since the samples were taken, over which the craft is taken to have covered ground at its present speed. Zero when left out. */
  age?: number | undefined;
}

/** How the ground turns beneath the craft, and which way the craft crosses it. */
export interface GroundRotation {
  /** The body's sidereal rotation period, seconds; negative for a body that turns westward. */
  period: number;
  /** The craft's latitude, degrees. */
  latitude: number;
  /** The direction the craft moves over the ground, degrees clockwise from north. */
  course: number;
}

/** The turning of the ground beneath a craft at `position` from the body's centre, moving over the ground at `velocity`, with the body's pole along z. */
export function groundRotationOf(
  period: number,
  position: Vec3,
  velocity: Vec3,
): GroundRotation {
  const up = scale(position, 1 / length(position));
  const north = sub([0, 0, 1], scale(up, up[2]));
  const east: Vec3 = [-up[1], up[0], 0];
  return {
    period,
    latitude: Math.asin(up[2]) / DEG,
    course: Math.atan2(dot(velocity, east), dot(velocity, north)) / DEG,
  };
}

/** The path the craft follows with its engines off, as the propagation provider gives it. */
export interface ProvidedFall {
  /** The path relative to the body the craft is landing on, with that body's pole along z. It should reach the ground. */
  path: SuppliedCoast;
  /** The moment on the path the craft is at. */
  at: number;
}

export interface SuicideBurnInputs {
  /** Height of the vessel's lowest point above terrain, metres (the burn datum). */
  heightFromTerrain: number | undefined;
  /** Altitude above sea level, metres: used only to evaluate local gravity. */
  altitudeAsl: number | undefined;
  /** Vertical speed, m/s; negative while descending (KSP sign convention). */
  verticalSpeed: number | undefined;
  /** Surface speed magnitude (full velocity vector), m/s. */
  surfaceSpeed: number | undefined;
  /** Parent body standard gravitational parameter GM, m^3/s^2 (`vessel.orbit.mu`). */
  mu: number | undefined;
  /** Parent body mean radius, metres. */
  bodyRadius: number | undefined;
  /** Available thrust, kN (`vessel.propulsion.availableThrust`). */
  availableThrust: number | undefined;
  /** Total (wet) vessel mass, tonnes (`vessel.propulsion.totalMass`). */
  totalMass: number | undefined;
  /** Effective exhaust velocity ve = Isp * g0, m/s, of the active engines (not a whole-vessel average); with `burnoutMass` it enables the rocket-equation model. */
  exhaustVelocity?: number | undefined;
  /** Vessel mass, tonnes, when the active stage's fuel runs out; fuel available now is `totalMass - burnoutMass`. */
  burnoutMass?: number | undefined;
  /** The stages that carry the burn on, in the order they light; they count only when the first stage's fuel is known. */
  laterStages?: readonly LaterStage[] | undefined;
  /** Seconds from the operator's first staging to thrust, for an engine still behind more than one staging; 0 when omitted. */
  ignitionDelay?: number | undefined;
  /** How the thrust of the engines that start the burn builds once they light. Thrust no entry covers, all of it when left out, is taken as full at once. */
  thrustBuildUp?: readonly ThrustBuildUp[] | undefined;
  /** The share of `availableThrust` the engines give now, 0 to 1, from which a burn begun now builds; 0 when omitted. */
  openNow?: number | undefined;
  /** The terrain the descent passes over. Past its last sample the ground holds that sample's height; without it the ground is level with the terrain beneath the craft. */
  terrainAhead?: TerrainAhead | undefined;
  /** The turning of the ground beneath the craft; without it the body is taken not to turn. */
  rotation?: GroundRotation | undefined;
  /** The provider's path of the coast from here. Without it the coast is flown under this body's gravity alone. Where the path ends above the ground the craft is not taken to reach it. */
  fall?: ProvidedFall | undefined;
}

export interface LandingSolution {
  state: LandingSolutionState;
  /** Local gravitational acceleration at the current radius, m/s^2. */
  gravity: number | null;
  /** Descent rate (downward-positive), m/s. */
  verticalSpeed: number | null;
  /** Horizontal component of the surface velocity, m/s, the tip-over axis. */
  horizontalSpeed: number | null;
  /** Time until the coast reaches the terrain, seconds; null when it does not. */
  timeToImpact: number | null;
  /** Speed at the terrain if nothing is done, m/s; null when the coast does not reach it. */
  speedAtImpact: number | null;
  /** Touchdown speed if the burn starts now, m/s: 0 when it stops the craft above the terrain. */
  bestSpeedAtImpact: number | null;
  /** Propellant dV of the burn begun at the latest ignition, or now once past it, gravity loss included, m/s. */
  burnDeltaV: number | null;
  /** Seconds of thrust in that burn, pauses between stages left out. */
  burnDuration: number | null;
  /** Height above terrain at which the burn must begin for the craft to stop at the surface; past that point it is the craft's own height. Null when the coast does not reach the surface. */
  ignitionAltitude: number | null;
  /** Seconds until the latest ignition; 0 when at or past the ignition point, null when the coast does not reach the surface. */
  suicideBurnCountdown: number | null;
  /** Max achievable deceleration from thrust, m/s^2 (`availableThrust/totalMass`). */
  maxAccel: number | null;
}

function finiteOrNull(x: number): number | null {
  return Number.isFinite(x) ? x : null;
}

function base(state: LandingSolutionState): LandingSolution {
  return {
    state,
    gravity: null,
    verticalSpeed: null,
    horizontalSpeed: null,
    timeToImpact: null,
    speedAtImpact: null,
    bestSpeedAtImpact: null,
    burnDeltaV: null,
    burnDuration: null,
    ignitionAltitude: null,
    suicideBurnCountdown: null,
    maxAccel: null,
  };
}

/** `availableThrust/totalMass` (kN/t = m/s^2), guarded: the max deceleration. */
function deriveMaxAccel(
  availableThrust: number | undefined,
  totalMass: number | undefined,
): number | null {
  if (availableThrust === undefined || totalMass === undefined) return null;
  if (!(totalMass > 0)) return null;
  return finiteOrNull(availableThrust / totalMass);
}

/**
 * The craft over the turning ground. Its axes are up, the way it first moved
 * over the ground, and the level direction to the left of that; they are
 * carried round the body with the craft and never turned about the vertical.
 */
interface CraftState {
  /** Distance from the body's centre. */
  r: number;
  /** Speed away from the body's centre. */
  vr: number;
  /** Speed over the ground along the way it first moved. */
  vt: number;
  /** Speed over the ground to the left of that. */
  vl: number;
  /** The angle travelled round the body, radians. */
  a: number;
  /** The body's rotation along each of the three axes, radians per second. */
  up: number;
  along: number;
  left: number;
}

/** The body's rotation on the axes of a craft just setting out on `course`. */
function spinOf(
  rotation: GroundRotation | undefined,
): Pick<CraftState, "up" | "along" | "left"> {
  const rate = rotation ? (2 * Math.PI) / rotation.period : 0;
  if (!rotation || !Number.isFinite(rate + rotation.latitude + rotation.course))
    return { up: 0, along: 0, left: 0 };
  const latitude = rotation.latitude * DEG;
  const course = rotation.course * DEG;
  return {
    up: rate * Math.sin(latitude),
    along: rate * Math.cos(latitude) * Math.cos(course),
    left: rate * Math.cos(latitude) * Math.sin(course),
  };
}

const speedOf = (s: CraftState) => Math.hypot(s.vr, s.vt, s.vl);

/** Twice the energy per unit mass the ground's turning adds at `s`: the square of the speed of the ground there. */
const turningEnergy = (s: CraftState) =>
  s.r * s.r * (s.along * s.along + s.left * s.left);

/** The rate at which the outward push of the ground's turning does work on the craft, per unit mass. */
const turningPower = (s: CraftState) =>
  s.r *
  ((s.along * s.along + s.left * s.left) * s.vr -
    s.up * (s.along * s.vt + s.left * s.vl));

/** Distance from the body's centre to the ground, by the angle travelled round the body. */
type Ground = (angle: number) => number;

/**
 * The ground along the path: `under` beneath the craft, raised by the terrain samples ahead of it.
 * Between two samples the ground stands at the higher of them, since a ridge between them is not in the samples.
 */
function groundOf(
  under: number,
  bodyRadius: number,
  ahead: TerrainAhead | undefined,
  groundSpeed: number,
): Ground {
  const distances = [0];
  const rises = [0];
  if (ahead !== undefined && ahead.distances.length === ahead.rises.length) {
    const covered = groundSpeed * Math.max(0, ahead.age ?? 0);
    ahead.distances.forEach((sampled, i) => {
      const distance = sampled - covered;
      const rise = ahead.rises[i];
      if (
        Number.isFinite(distance) &&
        Number.isFinite(rise) &&
        distance > distances[distances.length - 1]
      ) {
        distances.push(distance);
        rises.push(rise);
      }
    });
  }
  if (distances.length === 1) return () => under;
  const last = distances.length - 1;
  return (angle) => {
    const along = angle * bodyRadius;
    if (!(along > 0)) return under;
    if (along >= distances[last]) return under + rises[last];
    let i = 1;
    while (distances[i] < along) i++;
    return under + Math.max(rises[i - 1], rises[i]);
  };
}

/** Thrust in kN over a mass in tonnes that falls at `massFlow` t/s while burning; a flow of zero holds the mass. */
interface Engine {
  thrust: number;
  mass: number;
  massFlow: number;
}

/** Rates of change over the turning ground, under gravity and a thrust of `accel` held against the velocity over it. */
function rates(s: CraftState, mu: number, accel: number): CraftState {
  const { r, vr, vt, vl, up, along, left } = s;
  const speed = speedOf(s);
  const push = speed > 0 ? accel / speed : 0;
  return {
    r: vr,
    vr:
      -mu / (r * r) +
      (vt * vt + vl * vl) / r +
      2 * (left * vt - along * vl) +
      r * (along * along + left * left) -
      push * vr,
    vt: (-vr * vt) / r + 2 * (up * vl - left * vr) - r * up * along - push * vt,
    vl: (-vr * vl) / r + 2 * (along * vr - up * vt) - r * up * left - push * vl,
    a: Math.hypot(vt, vl) / r,
    up: (along * vt + left * vl) / r,
    along: (-up * vt) / r,
    left: (-up * vl) / r,
  };
}

function moved(s: CraftState, k: CraftState, dt: number): CraftState {
  return {
    r: s.r + k.r * dt,
    vr: s.vr + k.vr * dt,
    vt: s.vt + k.vt * dt,
    vl: s.vl + k.vl * dt,
    a: s.a + k.a * dt,
    up: s.up + k.up * dt,
    along: s.along + k.along * dt,
    left: s.left + k.left * dt,
  };
}

/** The craft a `share` of the way from `from` to `to`. */
function between(from: CraftState, to: CraftState, share: number): CraftState {
  const at = (key: keyof CraftState) =>
    from[key] + share * (to[key] - from[key]);
  return {
    r: at("r"),
    vr: at("vr"),
    vt: at("vt"),
    vl: at("vl"),
    a: at("a"),
    up: at("up"),
    along: at("along"),
    left: at("left"),
  };
}

/** One fourth-order Runge-Kutta step of `dt`, with the thrust acceleration at the step's start, middle and end. */
function step(
  s: CraftState,
  mu: number,
  dt: number,
  accel: readonly [number, number, number] = [0, 0, 0],
): CraftState {
  const k1 = rates(s, mu, accel[0]);
  const k2 = rates(moved(s, k1, dt / 2), mu, accel[1]);
  const k3 = rates(moved(s, k2, dt / 2), mu, accel[1]);
  const k4 = rates(moved(s, k3, dt), mu, accel[2]);
  const mean = (key: keyof CraftState) =>
    (k1[key] + 2 * k2[key] + 2 * k3[key] + k4[key]) / 6;
  return moved(
    s,
    {
      r: mean("r"),
      vr: mean("vr"),
      vt: mean("vt"),
      vl: mean("vl"),
      a: mean("a"),
      up: mean("up"),
      along: mean("along"),
      left: mean("left"),
    },
    dt,
  );
}

const COAST_STEPS = 256;
const MOST_COAST_STEPS = 4096;
const BURN_STEPS = 48;
const MOST_BURN_STEPS = 2048;
const IGNITION_HALVINGS = 22;
const IGNITION_SCAN = 24;

/** The unpowered fall from where the craft is, and when and where it meets the ground. */
interface Coast {
  /** The craft that many seconds into the fall. */
  after: (seconds: number) => CraftState;
  /** Seconds to the ground, or null when the fall turns upward before reaching it. */
  impactIn: number | null;
  /** The craft where the fall meets the ground, or null when it does not. */
  impact: CraftState | null;
}

/** The share of the step from `at` to `next` flown before it meets the ground, for a step that ends at or under it. */
function shareAboveGround(
  at: CraftState,
  next: CraftState,
  ground: Ground,
): number {
  const above = Math.max(0, at.r - ground(at.a));
  const below = ground(next.a) - next.r;
  return above + below > 0 ? above / (above + below) : 0;
}

function coastFrom(
  start: CraftState,
  mu: number,
  ground: Ground,
  roughSeconds: number,
): Coast {
  const dt = Math.min(4, Math.max(0.02, roughSeconds / COAST_STEPS));
  const samples = [start];
  const after = (seconds: number) => {
    const i = Math.min(
      samples.length - 1,
      Math.max(0, Math.floor(seconds / dt)),
    );
    return step(samples[i], mu, seconds - i * dt);
  };
  let at = start;
  for (let i = 0; i < MOST_COAST_STEPS; i++) {
    const next = step(at, mu, dt);
    if (next.r <= ground(next.a)) {
      const part = shareAboveGround(at, next, ground);
      const met = between(at, next, part);
      return {
        after,
        impactIn: (i + part) * dt,
        impact: { ...met, r: ground(met.a) },
      };
    }
    if (next.vr > 0) break;
    samples.push(next);
    at = next;
  }
  return { after, impactIn: null, impact: null };
}

/**
 * The fall along a provider's path. The craft on it is raised or lowered to the
 * height it is read at now, so the ground is where the reading puts it.
 */
function coastOn(
  { path, at: now }: ProvidedFall,
  start: CraftState,
  spin: number,
  ground: Ground,
  roughSeconds: number,
): Coast {
  const dt = Math.min(4, Math.max(0.02, roughSeconds / COAST_STEPS));
  const setOut = stateOnCoast(path, now);
  const lift = setOut ? start.r - length(setOut.pos) : 0;
  const samples = [start];
  /* The craft's axes on the path point the way it is moving over the ground there, and the angle round the body is added up from the samples. */
  const read = (seconds: number): CraftState | undefined => {
    const state = stateOnCoast(path, now + seconds);
    if (!state) return undefined;
    const i = Math.min(
      samples.length - 1,
      Math.max(0, Math.floor(seconds / dt)),
    );
    const from = samples[i];
    const since = seconds - i * dt;
    const next = craftOn(state.pos, state.vel, spin, lift);
    const rate = (s: CraftState) => Math.hypot(s.vt, s.vl) / s.r;
    return { ...next, a: from.a + ((rate(from) + rate(next)) / 2) * since };
  };
  const after = (seconds: number) =>
    read(seconds) ?? samples[samples.length - 1];
  for (let i = 0; i < MOST_COAST_STEPS; i++) {
    const at = samples[i];
    const next = read((i + 1) * dt);
    if (!next) break;
    if (next.r <= ground(next.a)) {
      const impactIn = (i + shareAboveGround(at, next, ground)) * dt;
      const met = after(impactIn);
      return { after, impactIn, impact: { ...met, r: ground(met.a) } };
    }
    if (next.vr > 0) break;
    samples.push(next);
  }
  return { after, impactIn: null, impact: null };
}

/** The craft at a place and velocity from the body's centre, its axes turned to the way it moves over the ground. */
function craftOn(
  position: Vec3,
  velocity: Vec3,
  spin: number,
  lift: number,
): CraftState {
  const r = length(position);
  const up = scale(position, 1 / r);
  const turning: Vec3 = [0, 0, spin];
  const ground = sub(velocity, cross(turning, position));
  const vr = dot(ground, up);
  const level = sub(ground, scale(up, vr));
  const vt = length(level);
  const along = vt > 0 ? scale(level, 1 / vt) : scale(level, 0);
  return {
    r: r + lift,
    vr,
    vt,
    vl: 0,
    a: 0,
    up: dot(turning, up),
    along: dot(turning, along),
    left: dot(turning, cross(up, along)),
  };
}

/** How a retrograde burn at full thrust ended. */
interface BurnEnd {
  /** `stopped` with its velocity gone, `ground` on reaching the ground first, `dry` when the burn's time ran out, `unresolved` when none happened in the steps allowed. */
  end: "stopped" | "ground" | "dry" | "unresolved";
  seconds: number;
  state: CraftState;
}

function burnFrom(
  start: CraftState,
  mu: number,
  engine: Engine,
  ground: Ground | null,
  mostSeconds: number,
): BurnEnd {
  const accelAt = (t: number) =>
    engine.thrust / (engine.mass - engine.massFlow * t);
  const pace = Math.min(
    1,
    Math.max(0.005, speedOf(start) / accelAt(0) / BURN_STEPS),
  );
  let at = start;
  let t = 0;
  for (let i = 0; i < MOST_BURN_STEPS; i++) {
    const speed = speedOf(at);
    // Beside thrust, only gravity and the outward push of the ground's turning along the path change the speed: turning the velocity does no work.
    const slowing =
      accelAt(t) +
      (at.vr * mu) / (at.r * at.r * speed) -
      turningPower(at) / speed;
    const left = slowing > 0 ? speed / slowing : Number.POSITIVE_INFINITY;
    const dt = Math.min(pace, mostSeconds - t);
    if (left <= dt) {
      const rest = {
        ...at,
        r: at.r + (at.vr * left) / 2,
        vr: 0,
        vt: 0,
        vl: 0,
      };
      if (ground !== null && rest.r <= ground(rest.a)) {
        return { end: "ground", seconds: t + left, state: at };
      }
      return { end: "stopped", seconds: t + left, state: rest };
    }
    if (!(dt > 0)) return { end: "dry", seconds: t, state: at };
    const next = step(at, mu, dt, [
      accelAt(t),
      accelAt(t + dt / 2),
      accelAt(t + dt),
    ]);
    if (ground !== null && next.r <= ground(next.a)) {
      const part = shareAboveGround(at, next, ground);
      return {
        end: "ground",
        seconds: t + part * dt,
        state: between(at, next, part),
      };
    }
    at = next;
    t += dt;
  }
  return { end: "unresolved", seconds: t, state: at };
}

/** One stretch of a burn: an engine and how long it runs. A pause between stages is an engine with no thrust. */
interface Leg {
  engine: Engine;
  seconds: number;
}

function pauseOf(mass: number, seconds: number): Leg {
  return { engine: { thrust: 0, mass, massFlow: 0 }, seconds };
}

/** Seconds of thrust building taken as one leg at its mean thrust, which keeps the impulse exact. */
const BUILD_UP_LEG_SECONDS = 0.1;
const MOST_BUILD_UP_FRAMES = 3000;

/** The share of full thrust in each physics frame after the engines light at `open`, up to the last frame short of full. */
function openingOf(
  buildUp: readonly ThrustBuildUp[],
  open: number,
): readonly number[] {
  const parts = buildUp
    .filter((b) => b.thrustShare > 0)
    .map((b) => ({ ...b, open }));
  const covered = parts.reduce((sum, b) => sum + b.thrustShare, 0);
  // Shares that round to a little over the whole are scaled back to it.
  const whole = Math.max(1, covered);
  const frames: number[] = [];
  while (frames.length < MOST_BUILD_UP_FRAMES) {
    for (const b of parts)
      b.open = nextThrottle(b.open, b.response, PHYSICS_STEP_SECONDS);
    if (parts.every((b) => b.open >= 1)) break;
    const building = parts.reduce((sum, b) => sum + b.thrustShare * b.open, 0);
    frames.push(Math.max(0, 1 - covered) + building / whole);
  }
  return frames;
}

/** An engine run until `fuelSeconds` of full thrust are spent, its thrust building first when `buildUp` says how. */
function runOf(
  engine: Engine,
  fuelSeconds: number,
  buildUp: readonly ThrustBuildUp[] | undefined,
  open = 0,
): Leg[] {
  const legs: Leg[] = [];
  let spent = 0;
  const frames = openingOf(buildUp ?? [], open);
  const perLeg = Math.round(BUILD_UP_LEG_SECONDS / PHYSICS_STEP_SECONDS);
  for (let i = 0; i < frames.length && spent < fuelSeconds; i += perLeg) {
    const group = frames.slice(i, i + perLeg);
    const mean = group.reduce((sum, f) => sum + f, 0) / group.length;
    const seconds = Math.min(
      group.length * PHYSICS_STEP_SECONDS,
      mean > 0 ? (fuelSeconds - spent) / mean : Number.POSITIVE_INFINITY,
    );
    legs.push({
      engine: {
        thrust: engine.thrust * mean,
        mass: engine.mass - engine.massFlow * spent,
        massFlow: engine.massFlow * mean,
      },
      seconds,
    });
    spent += mean * seconds;
  }
  return [
    ...legs,
    {
      engine: { ...engine, mass: engine.mass - engine.massFlow * spent },
      seconds: Math.max(0, fuelSeconds - spent),
    },
  ];
}

/** The legs flown in order from `start` until the craft stops, meets the ground or runs out of them, with the seconds of thrust and the delta-v they took. */
function burnThrough(
  start: CraftState,
  mu: number,
  legs: readonly Leg[],
  ground: Ground | null,
): BurnEnd & { deltaV: number } {
  let last: BurnEnd = { end: "dry", seconds: 0, state: start };
  let seconds = 0;
  let deltaV = 0;
  for (const { engine, seconds: most } of legs) {
    last = burnFrom(last.state, mu, engine, ground, most);
    if (engine.thrust > 0) {
      seconds += last.seconds;
      deltaV += deltaVOf(engine, last.seconds);
    }
    if (last.end !== "dry") break;
  }
  return { ...last, seconds, deltaV };
}

/** The delta-v of running `engine` for `seconds`: the rocket equation while the mass falls, else the steady acceleration over the time. */
function deltaVOf({ thrust, mass, massFlow }: Engine, seconds: number): number {
  return massFlow > 0
    ? (thrust / massFlow) * Math.log(mass / (mass - massFlow * seconds))
    : (thrust / mass) * seconds;
}

/** Speed over the ground at `impact` after an unpowered fall from `s`, by the energy the drop and the ground's turning add. */
function speedAtGround(s: CraftState, mu: number, impact: CraftState): number {
  return Math.sqrt(
    Math.max(
      0,
      speedOf(s) ** 2 +
        2 * mu * (1 / impact.r - 1 / s.r) +
        turningEnergy(impact) -
        turningEnergy(s),
    ),
  );
}

/** The craft's place and speeds as a landing solve starts from them, or the solution that says there is nothing to solve. */
function descentStart(inp: SuicideBurnInputs):
  | LandingSolution
  | {
      state: "started";
      h: number;
      vDown: number;
      bodyRadius: number;
      mu: number;
      r: number;
      g: number;
      horizontal: number | null;
    } {
  const h = inp.heightFromTerrain;
  const vDown =
    inp.verticalSpeed === undefined ? undefined : -inp.verticalSpeed;

  // Only meaningful while descending toward terrain still below the vessel.
  if (h === undefined || vDown === undefined || !(h > 0) || !(vDown > 0)) {
    return base("not-descending");
  }

  const { bodyRadius, mu, altitudeAsl } = inp;
  if (
    bodyRadius === undefined ||
    mu === undefined ||
    altitudeAsl === undefined
  ) {
    return base("no-solution");
  }
  const r = bodyRadius + altitudeAsl;
  const g = mu / (r * r);
  if (!(g > 0) || !Number.isFinite(g)) return base("no-solution");

  // The full vector's magnitude, guarded so a surface speed below its vertical component never gives a negative horizontal.
  const surf =
    inp.surfaceSpeed !== undefined && inp.surfaceSpeed > vDown
      ? inp.surfaceSpeed
      : vDown;
  const horizontal = finiteOrNull(
    Math.sqrt(Math.max(0, surf * surf - vDown * vDown)),
  );

  return { state: "started", h, vDown, bodyRadius, mu, r, g, horizontal };
}

/**
 * The craft's own speeds and pull on the way down, with no figure about
 * reaching the ground: what `solveSuicideBurn` gives of them, without flying
 * the fall or the burn. Its state is `not-descending`.
 */
export function descentSpeeds(inp: SuicideBurnInputs): LandingSolution {
  const from = descentStart(inp);
  if (from.state !== "started") return { ...from, state: "not-descending" };
  return {
    ...base("not-descending"),
    gravity: finiteOrNull(from.g),
    verticalSpeed: finiteOrNull(from.vDown),
    horizontalSpeed: from.horizontal,
    maxAccel: deriveMaxAccel(inp.availableThrust, inp.totalMass),
  };
}

export function solveSuicideBurn(inp: SuicideBurnInputs): LandingSolution {
  const from = descentStart(inp);
  if (from.state !== "started") return from;
  const { h, vDown, bodyRadius, mu, r, g, horizontal } = from;

  const start: CraftState = {
    r,
    vr: -vDown,
    vt: horizontal ?? 0,
    vl: 0,
    a: 0,
    ...spinOf(inp.rotation),
  };
  const ground = groundOf(
    r - h,
    bodyRadius,
    inp.terrainAhead,
    (start.vt * bodyRadius) / r,
  );
  // The fall over flat ground under the gravity here, which only sets how finely the coast is sampled.
  const roughFall = (-vDown + Math.sqrt(vDown * vDown + 2 * g * h)) / g;
  const { fall } = inp;
  const period = inp.rotation?.period;
  const coast = fall
    ? coastOn(
        fall,
        start,
        period ? (2 * Math.PI) / period : 0,
        ground,
        roughFall,
      )
    : coastFrom(start, mu, ground, roughFall);
  const timeToImpact =
    coast.impactIn === null ? null : finiteOrNull(coast.impactIn);
  const speedAtImpact =
    coast.impact === null
      ? null
      : finiteOrNull(
          fall ? speedOf(coast.impact) : speedAtGround(start, mu, coast.impact),
        );

  const aMax = deriveMaxAccel(inp.availableThrust, inp.totalMass);

  const solved: LandingSolution = {
    state: "vacuum-solved",
    gravity: finiteOrNull(g),
    verticalSpeed: finiteOrNull(vDown),
    horizontalSpeed: horizontal,
    timeToImpact,
    speedAtImpact,
    bestSpeedAtImpact: null,
    burnDeltaV: null,
    burnDuration: null,
    ignitionAltitude: null,
    suicideBurnCountdown: null,
    maxAccel: aMax,
  };

  const laterStages = inp.laterStages ?? [];
  // A suicide burn needs thrust to beat gravity (TWR > 1), from this stage or one after it.
  if (
    aMax === null ||
    !(
      aMax > g ||
      (aMax > 0 && laterStages.some((s) => s.thrust / s.startMass > g))
    )
  )
    return solved;
  const thrust = inp.availableThrust as number;
  const mass = inp.totalMass as number;

  // The craft lightens through the burn only when the active engine's exhaust velocity and burnout mass are known.
  const { exhaustVelocity, burnoutMass } = inp;
  const lightens =
    exhaustVelocity !== undefined &&
    burnoutMass !== undefined &&
    exhaustVelocity > 0 &&
    burnoutMass > 0 &&
    mass > burnoutMass;
  const massFlow = lightens ? thrust / exhaustVelocity : 0;
  const firstEngine: Engine = { thrust, mass, massFlow };
  const ignitionDelay = inp.ignitionDelay ?? 0;
  const laterLegs = laterStages.flatMap((stage) => {
    const flow = stage.thrust / stage.exhaustVelocity;
    return [
      pauseOf(stage.startMass, stage.pause),
      ...runOf(
        { thrust: stage.thrust, mass: stage.startMass, massFlow: flow },
        (stage.startMass - stage.burnoutMass) / flow,
        stage.thrustBuildUp,
      ),
    ];
  });
  const legsFrom = (open: number): Leg[] => [
    ...(ignitionDelay > 0 ? [pauseOf(mass, ignitionDelay)] : []),
    ...runOf(
      firstEngine,
      lightens ? (mass - burnoutMass) / massFlow : Number.POSITIVE_INFINITY,
      inp.thrustBuildUp,
      open,
    ),
    ...laterLegs,
  ];
  // The burn that prices a stop is not held to the fuel aboard, so a stop the craft cannot afford still has a price to compare; its last stage ends short of burning the whole craft.
  const beyondFuelOf = (legs: readonly Leg[]): Leg[] =>
    legs.map((leg, i) =>
      i === legs.length - 1 && leg.engine.massFlow > 0
        ? {
            ...leg,
            seconds: (leg.engine.mass / leg.engine.massFlow) * (1 - 1e-9),
          }
        : leg,
    );
  // A burn begun now carries on from the thrust the engines already give; one begun later follows a coast, so its engines light from closed.
  const legsNow = legsFrom(Math.min(1, Math.max(0, inp.openNow ?? 0)));
  const pricedNow = beyondFuelOf(legsNow);
  const pricedLater = beyondFuelOf(legsFrom(0));
  const pricedFrom = (seconds: number) =>
    seconds > 0 ? pricedLater : pricedNow;

  const now = burnThrough(start, mu, legsNow, ground);
  const bestSpeedAtImpact = ((): number | null => {
    if (now.end === "stopped") return 0;
    if (now.end === "ground") return speedOf(now.state);
    if (now.end === "unresolved") return null;
    // Fuel gone and still moving: the rest is a fall, if it comes down at all.
    const rest = coastFrom(now.state, mu, ground, roughFall);
    return rest.impact === null
      ? null
      : speedAtGround(now.state, mu, rest.impact);
  })();

  const stopsFrom = (seconds: number) =>
    burnThrough(coast.after(seconds), mu, pricedFrom(seconds), ground);
  /*
   * The ignition up to which every burn stops above the ground. Over uneven
   * ground a later burn can stop where an earlier one meets a ridge, so with
   * terrain given the coast is walked from now to the first burn that does
   * not stop, and the ignition is found by halving between that one and the
   * one before it.
   */
  const ignition = ((): { in: number; altitude: number } | null => {
    if (coast.impactIn === null) return null;
    if (stopsFrom(0).end !== "stopped") return { in: 0, altitude: h };
    let stops = 0;
    let hits = coast.impactIn;
    const walked = inp.terrainAhead === undefined ? 1 : IGNITION_SCAN;
    for (let i = 1; i < walked; i++) {
      const at = (coast.impactIn * i) / IGNITION_SCAN;
      if (stopsFrom(at).end !== "stopped") {
        hits = at;
        break;
      }
      stops = at;
    }
    for (let i = 0; i < IGNITION_HALVINGS; i++) {
      const mid = (stops + hits) / 2;
      if (stopsFrom(mid).end === "stopped") stops = mid;
      else hits = mid;
    }
    const at = coast.after(stops);
    return { in: stops, altitude: at.r - ground(at.a) };
  })();

  // Priced with the ground out of the way, so a burn begun too late still has a duration and a delta-v.
  const priced = burnThrough(
    coast.after(ignition?.in ?? 0),
    mu,
    pricedFrom(ignition?.in ?? 0),
    null,
  );
  const stopped = priced.end === "stopped";
  const burnDeltaV = stopped ? priced.deltaV : null;

  return {
    ...solved,
    bestSpeedAtImpact:
      bestSpeedAtImpact === null ? null : finiteOrNull(bestSpeedAtImpact),
    burnDeltaV: burnDeltaV === null ? null : finiteOrNull(burnDeltaV),
    burnDuration: stopped ? finiteOrNull(priced.seconds) : null,
    ignitionAltitude:
      ignition === null ? null : finiteOrNull(ignition.altitude),
    suicideBurnCountdown: ignition === null ? null : finiteOrNull(ignition.in),
  };
}
