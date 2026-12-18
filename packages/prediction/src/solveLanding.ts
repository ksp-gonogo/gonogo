/**
 * The suicide-burn solve, client-side from `vessel.flight`, `vessel.propulsion`, `vessel.orbit` and `trackingStation.bodies`.
 *
 * The descent is flown rather than estimated. The craft's state in the vertical plane of its velocity is integrated under the body's gravity at its true radius: coasting until the burn, then burning surface-retrograde at full thrust until its whole velocity is gone. Speed round the body holds the craft up as it does in orbit, so sideways speed costs height only through the time the burn takes to remove it.
 *
 * The surface is the terrain along the path ahead where `terrainAhead` gives it, and otherwise a sphere at the terrain height under the craft. The body's rotation is left out. The model has no drag, so the widget suppresses it on atmospheric bodies.
 *
 * With the active engine's exhaust velocity and burnout mass the craft lightens through the burn, which runs on through `laterStages` as each one empties, so "NO LANDING VECTOR" means no burn the whole craft can make lands safely. Without them the burn holds the deceleration the craft has now.
 */

export type LandingSolutionState =
  | "not-descending"
  | "vacuum-solved"
  | "no-solution";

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
  /** The terrain the descent passes over. Past its last sample the ground holds that sample's height; without it the ground is level with the terrain beneath the craft. */
  terrainAhead?: TerrainAhead | undefined;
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

/** The craft in the vertical plane of its velocity: distance from the body's centre, speed away from it, speed round it, and the angle it has travelled round the body, radians. */
interface PlaneState {
  r: number;
  vr: number;
  vt: number;
  a: number;
}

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

type Rates = [r: number, vr: number, vt: number, a: number];

/** Rates of change under gravity and a thrust of `accel` held against the velocity. */
function rates(s: PlaneState, mu: number, accel: number): Rates {
  const speed = Math.hypot(s.vr, s.vt);
  const push = speed > 0 ? accel / speed : 0;
  return [
    s.vr,
    -mu / (s.r * s.r) + (s.vt * s.vt) / s.r - push * s.vr,
    (-s.vr * s.vt) / s.r - push * s.vt,
    s.vt / s.r,
  ];
}

function moved(s: PlaneState, k: Rates, dt: number): PlaneState {
  return {
    r: s.r + k[0] * dt,
    vr: s.vr + k[1] * dt,
    vt: s.vt + k[2] * dt,
    a: s.a + k[3] * dt,
  };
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
      (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]) / 6,
    ],
    dt,
  );
}

const COAST_STEPS = 256;
const MOST_COAST_STEPS = 4096;
const BURN_STEPS = 48;
const MOST_BURN_STEPS = 2048;
const IGNITION_HALVINGS = 22;
const IGNITION_SCAN = 24;

/** The unpowered fall from `start`, sampled every `dt` seconds, and when and where it meets the ground. */
interface Coast {
  samples: PlaneState[];
  dt: number;
  /** Seconds to the ground, or null when the fall turns upward before reaching it. */
  impactIn: number | null;
  /** Distance from the body's centre where the fall meets the ground; the ground at the start when it does not. */
  impactRadius: number;
}

/** The share of the step from `at` to `next` flown before it meets the ground, for a step that ends at or under it. */
function shareAboveGround(
  at: PlaneState,
  next: PlaneState,
  ground: Ground,
): number {
  const above = Math.max(0, at.r - ground(at.a));
  const below = ground(next.a) - next.r;
  return above + below > 0 ? above / (above + below) : 0;
}

function coastFrom(
  start: PlaneState,
  mu: number,
  ground: Ground,
  roughSeconds: number,
): Coast {
  const dt = Math.min(4, Math.max(0.02, roughSeconds / COAST_STEPS));
  const samples = [start];
  let at = start;
  for (let i = 0; i < MOST_COAST_STEPS; i++) {
    const next = step(at, mu, dt);
    if (next.r <= ground(next.a)) {
      const part = shareAboveGround(at, next, ground);
      return {
        samples,
        dt,
        impactIn: (i + part) * dt,
        impactRadius: ground(at.a + part * (next.a - at.a)),
      };
    }
    if (next.vr > 0) break;
    samples.push(next);
    at = next;
  }
  return { samples, dt, impactIn: null, impactRadius: ground(start.a) };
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
  ground: Ground | null,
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
      const rest = { r: at.r + (at.vr * left) / 2, vr: 0, vt: 0, a: at.a };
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
        state: {
          r: at.r + part * (next.r - at.r),
          vr: at.vr + part * (next.vr - at.vr),
          vt: at.vt + part * (next.vt - at.vt),
          a: at.a + part * (next.a - at.a),
        },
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

/** The legs flown in order from `start` until the craft stops, meets the ground or runs out of them, with the seconds of thrust and the delta-v they took. */
function burnThrough(
  start: PlaneState,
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

  const start: PlaneState = { r, vr: -vDown, vt: horizontal ?? 0, a: 0 };
  const ground = groundOf(
    r - h,
    bodyRadius,
    inp.terrainAhead,
    (start.vt * bodyRadius) / r,
  );
  // The fall over flat ground under the gravity here, which only sets how finely the coast is sampled.
  const roughFall = (-vDown + Math.sqrt(vDown * vDown + 2 * g * h)) / g;
  const coast = coastFrom(start, mu, ground, roughFall);
  const timeToImpact =
    coast.impactIn === null ? null : finiteOrNull(coast.impactIn);
  const speedAtImpact =
    coast.impactIn === null
      ? null
      : finiteOrNull(speedAtGround(start, mu, coast.impactRadius));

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
  const withinFuel: Leg[] = [
    ...(ignitionDelay > 0 ? [pauseOf(mass, ignitionDelay)] : []),
    {
      engine: firstEngine,
      seconds: lightens
        ? (mass - burnoutMass) / massFlow
        : Number.POSITIVE_INFINITY,
    },
    ...laterStages.flatMap((stage) => {
      const flow = stage.thrust / stage.exhaustVelocity;
      return [
        pauseOf(stage.startMass, stage.pause),
        {
          engine: {
            thrust: stage.thrust,
            mass: stage.startMass,
            massFlow: flow,
          },
          seconds: (stage.startMass - stage.burnoutMass) / flow,
        },
      ];
    }),
  ];
  // The burn that prices a stop is not held to the fuel aboard, so a stop the craft cannot afford still has a price to compare; its last stage ends short of burning the whole craft.
  const beyondFuel = withinFuel.map((leg, i) =>
    i === withinFuel.length - 1 && leg.engine.massFlow > 0
      ? {
          ...leg,
          seconds: (leg.engine.mass / leg.engine.massFlow) * (1 - 1e-9),
        }
      : leg,
  );

  const now = burnThrough(start, mu, withinFuel, ground);
  const speedOf = (s: PlaneState) => Math.hypot(s.vr, s.vt);
  const bestSpeedAtImpact = ((): number | null => {
    if (now.end === "stopped") return 0;
    if (now.end === "ground") return speedOf(now.state);
    if (now.end === "unresolved") return null;
    // Fuel gone and still moving: the rest is a fall, if it comes down at all.
    const rest = coastFrom(now.state, mu, ground, roughFall);
    return rest.impactIn === null
      ? null
      : speedAtGround(now.state, mu, rest.impactRadius);
  })();

  const stopsFrom = (seconds: number) =>
    burnThrough(onCoast(coast, mu, seconds), mu, beyondFuel, ground);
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
    const at = onCoast(coast, mu, stops);
    return { in: stops, altitude: at.r - ground(at.a) };
  })();

  // Priced with the ground out of the way, so a burn begun too late still has a duration and a delta-v.
  const priced = burnThrough(
    onCoast(coast, mu, ignition?.in ?? 0),
    mu,
    beyondFuel,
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
