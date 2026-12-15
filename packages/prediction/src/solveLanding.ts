/**
 * The suicide-burn solve, client-side from `vessel.flight`, `vessel.propulsion`, `vessel.orbit` and `trackingStation.bodies`.
 *
 * The descent is flown rather than estimated. The craft's state in the vertical plane of its velocity is integrated under the body's gravity at its true radius: coasting until the burn, then burning surface-retrograde at full thrust until its whole velocity is gone. Speed round the body holds the craft up as it does in orbit, so sideways speed costs height only through the time the burn takes to remove it.
 *
 * The surface is a sphere at the terrain height under the craft, and the body's rotation is left out. The model has no drag, so the widget suppresses it on atmospheric bodies.
 *
 * With the active engine's exhaust velocity and burnout mass the craft lightens through the burn, which ends when the stage's fuel does, so "NO LANDING VECTOR" means no achievable burn lands safely. Without them the burn holds the deceleration the craft has now.
 */

export type LandingSolutionState =
  | "not-descending"
  | "vacuum-solved"
  | "no-solution";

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
  /** Duration of that burn, seconds. */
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

/** The craft in the vertical plane of its velocity: distance from the body's centre, speed away from it, and speed round it. */
interface PlaneState {
  r: number;
  vr: number;
  vt: number;
}

/** Thrust in kN over a mass in tonnes that falls at `massFlow` t/s while burning; a flow of zero holds the mass. */
interface Engine {
  thrust: number;
  mass: number;
  massFlow: number;
}

type Rates = [r: number, vr: number, vt: number];

/** Rates of change under gravity and a thrust of `accel` held against the velocity. */
function rates(s: PlaneState, mu: number, accel: number): Rates {
  const speed = Math.hypot(s.vr, s.vt);
  const push = speed > 0 ? accel / speed : 0;
  return [
    s.vr,
    -mu / (s.r * s.r) + (s.vt * s.vt) / s.r - push * s.vr,
    (-s.vr * s.vt) / s.r - push * s.vt,
  ];
}

function moved(s: PlaneState, k: Rates, dt: number): PlaneState {
  return { r: s.r + k[0] * dt, vr: s.vr + k[1] * dt, vt: s.vt + k[2] * dt };
}

/** One fourth-order Runge-Kutta step of `dt`, with the thrust acceleration at the step's start, middle and end. */
function step(
  s: PlaneState,
  mu: number,
  dt: number,
  accel: readonly [number, number, number] = [0, 0, 0],
): PlaneState {
  const k1 = rates(s, mu, accel[0]);
  const k2 = rates(moved(s, k1, dt / 2), mu, accel[1]);
  const k3 = rates(moved(s, k2, dt / 2), mu, accel[1]);
  const k4 = rates(moved(s, k3, dt), mu, accel[2]);
  return moved(
    s,
    [
      (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]) / 6,
      (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]) / 6,
      (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]) / 6,
    ],
    dt,
  );
}

const COAST_STEPS = 256;
const MOST_COAST_STEPS = 4096;
const BURN_STEPS = 48;
const MOST_BURN_STEPS = 2048;
const IGNITION_HALVINGS = 22;

/** The unpowered fall from `start`, sampled every `dt` seconds, and when it meets the sphere of radius `ground`. */
interface Coast {
  samples: PlaneState[];
  dt: number;
  /** Seconds to the ground, or null when the fall turns upward before reaching it. */
  impactIn: number | null;
}

function coastFrom(
  start: PlaneState,
  mu: number,
  ground: number,
  roughSeconds: number,
): Coast {
  const dt = Math.min(4, Math.max(0.02, roughSeconds / COAST_STEPS));
  const samples = [start];
  let at = start;
  for (let i = 0; i < MOST_COAST_STEPS; i++) {
    const next = step(at, mu, dt);
    if (next.r <= ground) {
      const part = (at.r - ground) / (at.r - next.r);
      return { samples, dt, impactIn: (i + part) * dt };
    }
    if (next.vr > 0) break;
    samples.push(next);
    at = next;
  }
  return { samples, dt, impactIn: null };
}

/** The craft `seconds` into the coast. */
function onCoast(coast: Coast, mu: number, seconds: number): PlaneState {
  const i = Math.min(
    coast.samples.length - 1,
    Math.max(0, Math.floor(seconds / coast.dt)),
  );
  return step(coast.samples[i], mu, seconds - i * coast.dt);
}

/** How a retrograde burn at full thrust ended. */
interface BurnEnd {
  /** `stopped` with its velocity gone, `ground` on reaching the ground first, `dry` when the burn's time ran out, `unresolved` when none happened in the steps allowed. */
  end: "stopped" | "ground" | "dry" | "unresolved";
  seconds: number;
  state: PlaneState;
}

function burnFrom(
  start: PlaneState,
  mu: number,
  engine: Engine,
  ground: number | null,
  mostSeconds: number,
): BurnEnd {
  const accelAt = (t: number) =>
    engine.thrust / (engine.mass - engine.massFlow * t);
  const speedOf = (s: PlaneState) => Math.hypot(s.vr, s.vt);
  const pace = Math.min(
    1,
    Math.max(0.005, speedOf(start) / accelAt(0) / BURN_STEPS),
  );
  let at = start;
  let t = 0;
  for (let i = 0; i < MOST_BURN_STEPS; i++) {
    const speed = speedOf(at);
    // Gravity along the path is the only thing beside thrust that changes the speed: turning the velocity does no work.
    const slowing = accelAt(t) + (at.vr * mu) / (at.r * at.r * speed);
    const left = slowing > 0 ? speed / slowing : Number.POSITIVE_INFINITY;
    const dt = Math.min(pace, mostSeconds - t);
    if (left <= dt) {
      const rest = { r: at.r + (at.vr * left) / 2, vr: 0, vt: 0 };
      if (ground !== null && rest.r <= ground) {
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
    if (ground !== null && next.r <= ground) {
      const part = (at.r - ground) / (at.r - next.r);
      return {
        end: "ground",
        seconds: t + part * dt,
        state: {
          r: ground,
          vr: at.vr + part * (next.vr - at.vr),
          vt: at.vt + part * (next.vt - at.vt),
        },
      };
    }
    at = next;
    t += dt;
  }
  return { end: "unresolved", seconds: t, state: at };
}

/** Speed on reaching `ground` after an unpowered fall from `s`, by the energy the drop adds. */
function speedAtGround(s: PlaneState, mu: number, ground: number): number {
  return Math.sqrt(
    Math.max(0, s.vr * s.vr + s.vt * s.vt + 2 * mu * (1 / ground - 1 / s.r)),
  );
}

export function solveSuicideBurn(inp: SuicideBurnInputs): LandingSolution {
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

  const ground = r - h;
  const start: PlaneState = { r, vr: -vDown, vt: horizontal ?? 0 };
  // The fall over flat ground under the gravity here, which only sets how finely the coast is sampled.
  const roughFall = (-vDown + Math.sqrt(vDown * vDown + 2 * g * h)) / g;
  const coast = coastFrom(start, mu, ground, roughFall);
  const timeToImpact =
    coast.impactIn === null ? null : finiteOrNull(coast.impactIn);
  const speedAtImpact =
    coast.impactIn === null
      ? null
      : finiteOrNull(speedAtGround(start, mu, ground));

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

  // A suicide burn needs thrust to beat gravity (TWR > 1).
  if (aMax === null || !(aMax > g)) return solved;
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
  const engine: Engine = { thrust, mass, massFlow };
  const fuelSeconds = lightens
    ? (mass - burnoutMass) / massFlow
    : Number.POSITIVE_INFINITY;
  // The burn that prices a stop is not held to the fuel aboard, so a stop the stage cannot afford still has a price to compare; it ends short of burning the whole craft.
  const anySeconds = lightens
    ? (mass / massFlow) * (1 - 1e-9)
    : Number.POSITIVE_INFINITY;

  const now = burnFrom(start, mu, engine, ground, fuelSeconds);
  const speedOf = (s: PlaneState) => Math.hypot(s.vr, s.vt);
  const bestSpeedAtImpact = ((): number | null => {
    if (now.end === "stopped") return 0;
    if (now.end === "ground") return speedOf(now.state);
    if (now.end === "unresolved") return null;
    // Fuel gone and still moving: the rest is a fall, if it comes down at all.
    const rest = coastFrom(now.state, mu, ground, roughFall);
    return rest.impactIn === null ? null : speedAtGround(now.state, mu, ground);
  })();

  const stopsFrom = (seconds: number) =>
    burnFrom(onCoast(coast, mu, seconds), mu, engine, ground, anySeconds);
  // The latest ignition that still stops above the ground, by halving the coast between a burn that does and one that does not.
  const ignition = ((): { in: number; altitude: number } | null => {
    if (coast.impactIn === null) return null;
    if (stopsFrom(0).end !== "stopped") return { in: 0, altitude: h };
    let stops = 0;
    let hits = coast.impactIn;
    for (let i = 0; i < IGNITION_HALVINGS; i++) {
      const mid = (stops + hits) / 2;
      if (stopsFrom(mid).end === "stopped") stops = mid;
      else hits = mid;
    }
    return { in: stops, altitude: onCoast(coast, mu, stops).r - ground };
  })();

  // Priced with the ground out of the way, so a burn begun too late still has a duration and a delta-v.
  const priced = burnFrom(
    onCoast(coast, mu, ignition?.in ?? 0),
    mu,
    engine,
    null,
    anySeconds,
  );
  const stopped = priced.end === "stopped";
  const burnDeltaV = !stopped
    ? null
    : lightens
      ? exhaustVelocity * Math.log(mass / (mass - massFlow * priced.seconds))
      : aMax * priced.seconds;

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
