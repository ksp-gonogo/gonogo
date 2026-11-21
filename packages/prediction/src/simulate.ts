import { localGravity, STANDARD_GRAVITY } from "@ksp-gonogo/sitrep-sdk/maths";
import { airAt, KPA_PER_ATM, warmed } from "./body";
import {
  coast as coastOn,
  periapsisRadius,
  SolarSystem,
  type State,
  sphereAt,
  timeToPeriapsis,
} from "./conic";
import { LiveCraft } from "./liveCraft";
import {
  add,
  advanceRate,
  clamp,
  conjugate,
  cross,
  DEG,
  dot,
  integrateBodyRate,
  invertSymmetric,
  length,
  type Mat3,
  mulMatVec,
  multiply,
  normalize,
  normalizeQuat,
  perpendicular,
  type Quat,
  quatFromAxes,
  rotate,
  scale,
  sub,
  type Vec3,
  ZERO,
} from "./math";
import { ModelRun, type ModelStep } from "./models";
import { orbitOf } from "./orbit";
import type {
  AeroModel,
  HandSlack,
  Pilot,
  PilotAttitude,
  PilotCommand,
  PilotState,
} from "./providers";
import { holdAttitude, newHold } from "./steering";
import { closestOnCoast, coastFor, stateOnCoast } from "./suppliedCoast";
import type {
  Arrival,
  CoastSeed,
  PilotEvent,
  PredictedSample,
  PredictedStageDv,
  PredictionBody,
  PredictionInput,
  PredictionRun,
  RunConditions,
  RunOutcome,
  StageMark,
  SuppliedCoast,
  TrackPoint,
} from "./types";

export interface SimulateOptions {
  aero: AeroModel;
  pilot: Pilot;
  /** What the run flies at in place of the model's own figures. A multiple left out is 1. */
  conditions?: Partial<RunConditions>;
  /** The pilot's slack at the controls, handed to a pilot that flies by hand. */
  hand?: HandSlack;
  /** `"track"` leaves the run's samples empty and records its track alone. Absent records both. */
  record?: "full" | "track";
  /** Seconds per step while the craft is under thrust or in air. */
  dt?: number;
  /** Seconds of flight after which a run that has neither come down nor settled into orbit ends as still flying. */
  maxTime?: number;
  /** Seconds between samples. */
  sampleInterval?: number;
  /**
   * The height of the ground where the craft comes down on the launch body,
   * in metres above sea level. The run ends when the craft falls to it, and
   * parachutes open by their height above it. Absent is sea level.
   */
  ground?: number;
  /**
   * `"dynamic"` turns the craft by the torques on it. `"commanded"` points it
   * wherever the pilot asks at once and models no rotation, which leaves out
   * every loss from a craft that does not hold its heading.
   */
  attitude?: "dynamic" | "commanded";
  /** The run's draw of the ullage error source, from 0 to 1. Absent is the main run, which takes the middle at every light. */
  ullage?: number;
}

/** The most seconds a run from flight goes on past its last burn: 72 hours. */
export const FLIGHT_COAST_LIMIT = 72 * 3_600;
/** Seconds between the points of a run's track. */
const TRACK_INTERVAL = 1;
/** Seconds between two steps of the models' coast past the end of a flight. */
const RESOURCE_COAST_STEP = 10;
/** Seconds after which the models' coast past the end of a flight stops. */
const COAST_HORIZON = 6 * 3_600;
/** Orbits after which the models' coast past the end of a flight stops. */
const COAST_ORBITS = 4;
/** The most seconds a coast is carried forward in one go, short enough that no sphere of influence is crossed whole. */
const LONGEST_COAST = 60;
/**
 * The seconds between two samples of a coast, at most: a coast is sampled
 * about four times while the craft travels its own height, so a long transfer
 * is not tens of thousands of samples and a pass close over a body is still
 * drawn smoothly.
 */
const COAST_SAMPLE_LIMIT = 60;

/** Dynamic pressure, in kPa, above which the air is taken to press on the craft for judging whether it holds its path. */
const PRESSING = 5;
/** Degrees off its path at which a craft counts as having left it. */
const DEPARTED = 30;

/** The first moment in 0 to `end` at which `crossed` holds, to within `within`, for a `crossed` that holds at `end` and, once it holds, holds after. */
function firstTrue(
  crossed: (at: number) => boolean,
  end: number,
  within: number,
): number {
  let lo = 0;
  let hi = end;
  while (hi - lo > within) {
    const mid = (lo + hi) / 2;
    if (crossed(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The shortest rotation that turns the unit vector `from` onto `to`. */
function rotationBetween(from: Vec3, to: Vec3): Quat {
  const axis = cross(from, to);
  const sine = length(axis);
  const cosine = dot(from, to);
  if (sine < 1e-12) {
    if (cosine > 0) return [0, 0, 0, 1];
    const any = perpendicular(from);
    return [any[0], any[1], any[2], 0];
  }
  const half = Math.atan2(sine, cosine) / 2;
  const s = Math.sin(half) / sine;
  return normalizeQuat([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)]);
}

const quadratic = (m: Mat3, v: Vec3) => dot(v, mulMatVec(m, v));

/**
 * Flies the craft once, from the pad or from `input.start` where it is
 * already flying: a rigid body over a turning, round body,
 * under gravity, its engines, the aero model and the pilot. It stops when the
 * craft comes down to a body's datum, settles into an orbit clear of the air
 * with the pilot done, or `maxTime` passes.
 *
 * With the input's system of bodies, a long coast the pilot asks for is
 * carried along its conic, and the craft passes from one sphere of influence
 * to the next as patched conics do: into a body that orbits the one it is
 * about, and out to the parent of the one it leaves. Only the body the run
 * starts about has air.
 */
export async function simulate(
  input: PredictionInput,
  options: SimulateOptions,
): Promise<PredictionRun> {
  const { craft, body: home, launch, plan } = input;
  const system = SolarSystem.of(input);
  const dtFlight = options.dt ?? 0.02;
  const sampleEvery = options.sampleInterval ?? 0.5;
  const aeroScale = options.conditions?.aero ?? 1;
  const thrustScale = options.conditions?.thrust ?? 1;
  const flowScale = thrustScale / (options.conditions?.isp ?? 1);
  const temperatureScale = options.conditions?.temperature ?? 1;
  const full = options.record !== "track";
  const dynamic = (options.attitude ?? "dynamic") === "dynamic";
  const homeSpin = (2 * Math.PI) / home.rotationPeriod;
  /* The body the craft is about, its air's top and its turn: the launch body's until the craft leaves its sphere of influence. */
  let body: PredictionBody = home;
  let depth = home.atmosphere?.depth ?? 0;
  let spinRate = homeSpin;
  let spin: Vec3 = [0, 0, spinRate];
  const enter = (name: string) => {
    const b = name === home.name ? undefined : system?.body(name);
    body = b
      ? {
          name: b.name,
          radius: b.radius,
          mu: b.mu,
          rotationPeriod: b.rotationPeriod ?? Number.POSITIVE_INFINITY,
        }
      : home;
    depth = body.atmosphere?.depth ?? 0;
    spinRate = (2 * Math.PI) / body.rotationPeriod;
    spin = [0, 0, spinRate];
  };

  const flying = input.start;
  /* The one ground height is the landing place's, so it is the launch body's alone, and a craft climbing past it from a lower pad has not met it. */
  const floor = () => (body === home ? (options.ground ?? 0) : 0);

  const live = new LiveCraft(craft);
  if (flying) live.resumeAt(flying.stage);
  const run = options.pilot.begin(plan.steps, options.hand, !!flying);
  const models = new ModelRun(
    input.models ?? [],
    craft.parts,
    options.ullage,
    full,
  );
  let effects = models.effects();
  /* The acceleration the craft felt at the last step, gravity aside, and the time the models were last run to. */
  let lastFelt = 0;
  let modelledTo = 0;
  let untilCondition = Number.POSITIVE_INFINITY;
  /* A run whose pilot flies a transfer may coast for as long as the target takes to go once round. */
  const transferTime = plan.steps
    .filter((step) => step.kind === "transfer" && run.covers.has(step.id))
    .reduce((most, step) => {
      const to = system?.body(String(step.inputs.to ?? ""));
      const parent = to?.parent ? system?.body(to.parent) : undefined;
      if (!to?.orbit || !parent) return most;
      return Math.max(
        most,
        2 * Math.PI * Math.sqrt(to.orbit.sma ** 3 / parent.mu),
      );
    }, 0);
  /* A run from flight lasts past its last burn by as long as the pilot coasts on after it. */
  const lastBurn = plan.steps.reduce(
    (latest, step) =>
      step.kind === "burn" && typeof step.inputs.at === "number"
        ? Math.max(latest, step.inputs.at)
        : latest,
    0,
  );
  /* Each wait of the plan adds the time it holds the craft: its length, its game time, or as long as a coast may go for a condition. */
  const waited = plan.steps.reduce((sum, step) => {
    const v = step.inputs;
    if (step.kind === "wait-time" && typeof v.duration === "number")
      return sum + v.duration;
    if (step.kind === "wait-ut" && typeof v.ut === "number")
      return Math.max(sum, v.ut - (input.system?.ut ?? 0));
    return step.kind.startsWith("wait-") ? sum + FLIGHT_COAST_LIMIT : sum;
  }, 0);
  const maxTime =
    options.maxTime ??
    3_600 +
      transferTime +
      (flying ? lastBurn + waited + FLIGHT_COAST_LIMIT : 0);
  let config = options.aero.configure(live.aeroParts());
  let shape = live.shapeVersion;

  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  const rootRotation: Quat = root?.rotation ?? [0, 0, 0, 1];
  const forward = rotate(rootRotation, [0, 1, 0]);
  const axisA = perpendicular(forward);
  const axisB = cross(forward, axisA);

  const frameAt = (p: Vec3) => {
    const up = normalize(p);
    const east = normalize(cross([0, 0, 1], up));
    const north = cross(up, east);
    return { up, east, north };
  };
  /* The craft stands on the pad with its root part's up along the local vertical. */
  const padAttitude = (p: Vec3): Quat => {
    const { up, east } = frameAt(p);
    return multiply(
      quatFromAxes(east, up, cross(east, up)),
      conjugate(rootRotation),
    );
  };
  /* The launch body's prime meridian lies along +X at the start; another body's is placed by the system. */
  const meridian = (time: number) =>
    body === home || !system
      ? homeSpin * time
      : system.meridian(body.name, time);
  const geo = (p: Vec3, time: number) => {
    const r = length(p);
    const lon = Math.atan2(p[1], p[0]) / DEG - meridian(time) / DEG;
    return {
      latitude: Math.asin(p[2] / r) / DEG,
      longitude: ((((lon + 180) % 360) + 360) % 360) - 180,
      altitude: r - body.radius,
    };
  };

  const r0 = body.radius + launch.altitude;
  let pos: Vec3 = flying
    ? flying.position
    : [
        r0 * Math.cos(launch.latitude * DEG) * Math.cos(launch.longitude * DEG),
        r0 * Math.cos(launch.latitude * DEG) * Math.sin(launch.longitude * DEG),
        r0 * Math.sin(launch.latitude * DEG),
      ];
  let vel: Vec3 = flying ? flying.velocity : cross(spin, pos);
  /* A flying craft's own attitude is not read, so it starts pointed along its path. */
  let attitude = flying
    ? rotationBetween(forward, normalize(vel))
    : padAttitude(pos);
  let rate: Vec3 = ZERO;
  let t = 0;
  let onPad = !flying;
  let command: PilotCommand = { throttle: 0 };
  let nextAsk = 0;
  let nextSample = 0;
  let nextTrack = 0;
  const track: TrackPoint[] = [];
  const point = (time: number, at: ReturnType<typeof geo>): TrackPoint =>
    body === home ? { t: time, ...at } : { t: time, ...at, body: body.name };
  const encounters: PilotEvent[] = [];
  let arrival: Arrival | undefined;
  /* Where each coast in vacuum began, and the one under way with the supplied path it rides, if one was given for it. */
  const coastSeeds: CoastSeed[] = [];
  let coast: { seed: CoastSeed; path?: SuppliedCoast } | undefined;
  /* The run time of the periapsis the craft is falling to on arriving at a body, until it passes it. */
  let periapsisDue: number | undefined;
  const hold = newHold();
  let control: Vec3 = ZERO;

  const samples: PredictedSample[] = [];
  const stages: StageMark[] = [];
  let apex = {
    t: 0,
    altitude: flying ? length(pos) - body.radius : launch.altitude,
  };
  let departedAt: number | undefined;
  let maxAngleOfAttack = 0;
  let outcome: RunOutcome | undefined;
  let error: string | undefined;
  let dvCache: { key: string; rows: PredictedStageDv[] } | undefined;

  const direction = (
    want: PilotAttitude,
    p: Vec3,
    airVel: Vec3,
  ): Vec3 | undefined => {
    if (want.kind === "direction") return normalize(want.direction);
    if (want.kind === "heading") {
      const { up, east, north } = frameAt(p);
      const pitch = want.pitch * DEG;
      const heading = want.heading * DEG;
      return normalize(
        add(
          scale(up, Math.sin(pitch)),
          add(
            scale(north, Math.cos(pitch) * Math.cos(heading)),
            scale(east, Math.cos(pitch) * Math.sin(heading)),
          ),
        ),
      );
    }
    const along = want.frame === "surface" ? airVel : vel;
    if (length(along) < 1) return undefined;
    return scale(normalize(along), want.kind === "prograde" ? 1 : -1);
  };

  while (t < maxTime) {
    const here = geo(pos, t);
    const { up, east, north } = frameAt(pos);
    const air = warmed(airAt(body, here.altitude), temperatureScale);
    const pressureAtm = air.pressure / KPA_PER_ATM;
    const airVel = sub(vel, cross(spin, pos));
    const airSpeed = length(airVel);
    const q = 0.0005 * air.density * airSpeed * airSpeed;
    const mach = air.soundSpeed > 0 ? airSpeed / air.soundSpeed : 0;
    const mass = live.massProperties();
    const orbit = orbitOf(pos, vel, body.mu, body.radius, t);
    const nose = rotate(attitude, forward);
    const pitchNow = Math.asin(clamp(dot(nose, up), -1, 1)) / DEG;
    const headingNow =
      (((Math.atan2(dot(nose, east), dot(nose, north)) / DEG) % 360) + 360) %
      360;
    const verticalSpeed = dot(vel, up);
    const modelStep: ModelStep = {
      t,
      body: body.name,
      altitude: here.altitude,
      star: models.any ? system?.star(body.name, pos, t) : undefined,
      attitude,
      steering:
        Math.abs(control[0]) + Math.abs(control[1]) + Math.abs(control[2]),
      onPad,
      felt: lastFelt,
    };
    if (models.any) {
      models.advance(live, modelStep, t - modelledTo);
      modelledTo = t;
      effects = models.effects();
      untilCondition = models.untilNextCondition(live, modelStep);
    }
    const available =
      live.burns(1, pressureAtm).reduce((s, b) => s + b.thrust, 0) *
      thrustScale;

    /* With no control the pilot has nothing to act with, so the last command stands. */
    const controlled = !effects.has("no-control");
    if (t >= nextAsk && !run.finished && !run.error && controlled) {
      const state: PilotState = {
        t,
        body: body.name,
        position: pos,
        velocity: vel,
        timeToPeriapsis:
          orbit.timeToPeriapsis ?? timeToPeriapsis({ pos, vel }, body.mu),
        altitude: here.altitude,
        apoapsis: orbit.apoapsis,
        periapsis: orbit.periapsis,
        timeToApoapsis: orbit.timeToApoapsis,
        verticalSpeed,
        surfaceSpeed: airSpeed,
        orbitalSpeed: length(vel),
        latitude: here.latitude,
        longitude: here.longitude,
        mass: mass.mass,
        availableThrust: available,
        stage: live.stage,
        stageResources: live.stageResources(),
        enginesAhead: live.enginesAhead,
        parachutesAhead: live.parachutesAhead,
        pressure: air.pressure,
        dynamicPressure: q,
        heading: headingNow,
        pitch: pitchNow,
        effects: [...effects],
        status: onPad
          ? "prelaunch"
          : here.altitude < depth
            ? "flying"
            : orbit.periapsis > depth
              ? "orbiting"
              : "sub-orbital",
      };
      const answer = run.step(state);
      command = answer instanceof Promise ? await answer : answer;
      nextAsk = t + (command.holdFor ?? 0);
      const staging = effects.has("no-staging") ? 0 : (command.stage ?? 0);
      for (let i = 0; i < staging; i++) {
        const fired = live.fireStage();
        if (fired) stages.push(live.mark(t, here, fired));
      }
      if (command.parachutes) live.armParachutes();
    }
    if (run.error && !error) error = run.error;
    const throttle =
      run.error || run.finished ? 0 : clamp(command.throttle, 0, 1);

    live.updateParachutes(pressureAtm, here.altitude - floor());
    if (live.shapeVersion !== shape) {
      shape = live.shapeVersion;
      config = options.aero.configure(live.aeroParts());
    }

    if (models.any) models.ignite(live, throttle, modelStep);
    const burns = live.burns(throttle, pressureAtm);
    if (thrustScale !== 1 || flowScale !== 1) {
      for (const burn of burns) {
        burn.thrust *= thrustScale;
        burn.massFlow *= flowScale;
      }
    }
    const thrustNow = burns.reduce((s, b) => s + b.thrust, 0);
    const flowNow = burns.reduce((s, b) => s + b.massFlow, 0);

    const wanted =
      command.attitude &&
      !run.error &&
      controlled &&
      !effects.has("no-steering")
        ? direction(command.attitude, pos, airVel)
        : undefined;
    const inAir = air.density > 0 && airSpeed > 0.01;
    const coasting = !inAir && burns.length === 0;

    /* The controls: an attitude hold on the craft's own control torque. */
    let gimbalA = 0;
    let gimbalB = 0;
    const engines = burns.map((burn) => {
      const e = burn.part.engine;
      const at = add(
        burn.part.position,
        rotate(burn.part.rotation, e?.thrustPosition ?? ZERO),
      );
      const lever = dot(sub(at, mass.centreOfMass), forward);
      const swing = Math.sin((e?.gimbalRange ?? 0) * DEG);
      gimbalA += burn.thrust * swing * Math.abs(lever);
      gimbalB += burn.thrust * swing * Math.abs(lever);
      return { burn, at, lever, swing };
    });
    let wheelA = 0;
    let wheelB = 0;
    let wheelRoll = 0;
    const wheels =
      controlled && !effects.has("no-sas") && !effects.has("no-steering");
    for (const s of live.aeroParts()) {
      const wheel = s.part.reactionWheel;
      if (!wheel || !wheels) continue;
      wheelA += wheel.pitch;
      wheelB += wheel.yaw;
      wheelRoll += wheel.roll;
    }
    if (dynamic && !onPad && !coasting) {
      control = holdAttitude(
        hold,
        forward,
        axisA,
        axisB,
        wanted ? rotate(conjugate(attitude), wanted) : undefined,
        rate,
        {
          a: quadratic(mass.inertia, axisA),
          b: quadratic(mass.inertia, axisB),
          roll: quadratic(mass.inertia, forward),
        },
        { a: gimbalA + wheelA, b: gimbalB + wheelB, roll: wheelRoll },
        dtFlight,
      );
      if (!wanted) control = ZERO;
    } else {
      control = ZERO;
    }

    /* Forces and torques in the craft's frame, in kN and kN·m. */
    let force: Vec3 = ZERO;
    let torque: Vec3 = add(
      add(scale(axisA, control[0] * wheelA), scale(axisB, control[1] * wheelB)),
      scale(forward, control[2] * wheelRoll),
    );
    for (const { burn, at, lever, swing } of engines) {
      const straight = rotate(
        burn.part.rotation,
        burn.part.engine?.thrustDirection ?? [0, 1, 0],
      );
      const side = lever < 0 ? swing : -swing;
      const pushed = scale(
        normalize(
          add(
            straight,
            add(
              scale(cross(forward, axisA), control[0] * side),
              scale(cross(forward, axisB), control[1] * side),
            ),
          ),
        ),
        burn.thrust,
      );
      force = add(force, pushed);
      torque = add(torque, cross(sub(at, mass.centreOfMass), pushed));
    }
    const angleOfAttack =
      airSpeed > 1
        ? Math.acos(clamp(dot(nose, airVel) / airSpeed, -1, 1)) / DEG
        : 0;
    if (inAir) {
      const loads = config.loads({
        velocity: rotate(conjugate(attitude), airVel),
        angularVelocity: rate,
        centreOfMass: mass.centreOfMass,
        density: air.density,
        pressure: air.pressure,
        mach,
        partMass: mass.partMass,
      });
      if (!loads) {
        error = "the aero model has no answer for this flight";
        outcome = { kind: "flying", t };
        break;
      }
      force = add(force, scale(loads.force, aeroScale));
      torque = add(torque, scale(loads.torque, aeroScale));
      if (!onPad && q > PRESSING) {
        if (angleOfAttack > maxAngleOfAttack) maxAngleOfAttack = angleOfAttack;
        if (angleOfAttack > DEPARTED && departedAt === undefined)
          departedAt = t;
      }
    }

    const pushedWorld = rotate(attitude, force);
    const pull = localGravity(body.mu, length(pos)) ?? 0;
    const gravity = scale(up, -pull);
    const felt = scale(pushedWorld, 1 / mass.mass);
    lastFelt = length(felt);

    /* A coast handed over by the pilot is sampled less often, the more so the higher the craft. */
    const longCoast =
      !!system &&
      coasting &&
      !onPad &&
      nextAsk > t &&
      !run.finished &&
      !run.error;
    const coastEvery = longCoast
      ? clamp(
          here.altitude / Math.max(1, length(vel)) / 4,
          sampleEvery,
          COAST_SAMPLE_LIMIT,
        )
      : 0;
    if (t >= nextTrack) {
      nextTrack = longCoast
        ? Math.min(t + Math.max(TRACK_INTERVAL, coastEvery), nextAsk)
        : nextTrack + TRACK_INTERVAL;
      track.push(point(t, here));
    }
    /* The run ends on this pass once it is in orbit with nothing left to burn or fly, and its last moment is sampled whenever it falls. */
    const waiting = nextAsk > t && !run.finished && !run.error;
    const inOrbit =
      !inAir &&
      here.altitude > depth &&
      orbit.periapsis > depth &&
      (orbit.ecc < 1 || run.finished || run.error !== undefined) &&
      (run.finished || run.error !== undefined || (available <= 0 && !waiting));
    if (full && (t >= nextSample || inOrbit)) {
      nextSample = longCoast
        ? Math.min(t + coastEvery, nextAsk)
        : nextSample + sampleEvery;
      const key = `${live.stage}:${mass.mass.toFixed(6)}:${pressureAtm.toFixed(4)}`;
      if (dvCache?.key !== key)
        dvCache = { key, rows: live.remainingDv(pressureAtm) };
      const rows = dvCache.rows;
      samples.push({
        t,
        body: body.name,
        flight: {
          latitude: here.latitude,
          longitude: here.longitude,
          altitudeAsl: here.altitude,
          verticalSpeed,
          surfaceSpeed: airSpeed,
          orbitalSpeed: length(vel),
          gForce: onPad ? 1 : length(felt) / STANDARD_GRAVITY,
          dynamicPressureKPa: q,
          mach,
          atmDensity: air.density,
          atmosphericTemperature:
            air.temperature > 0 ? air.temperature : undefined,
        },
        orbit: {
          sma: orbit.sma,
          ecc: orbit.ecc,
          inc: orbit.inc,
          lan: orbit.lan,
          argPe: orbit.argPe,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
          timeToAp: orbit.timeToApoapsis,
          timeToPe: orbit.timeToPeriapsis,
          apoapsis: orbit.apoapsis,
          periapsis: orbit.periapsis,
          mu: body.mu,
        },
        propulsion: {
          totalMass: mass.mass,
          dryMass: mass.dryMass,
          currentThrust: thrustNow,
          availableThrust: available,
          massFlow: flowNow,
        },
        control: {
          throttle,
          pitch: control[0],
          yaw: control[1],
          roll: control[2],
        },
        attitude: { heading: headingNow, pitch: pitchNow, angleOfAttack },
        structure: { currentStage: live.stage, partCount: live.partCount },
        resources: live.resourceTotals(),
        tanks: live.tanks(),
        dv: {
          stages: rows,
          summary: {
            stageCount: rows.length,
            totalDvVac: rows.reduce((s, r) => s + r.dvVac, 0),
            totalDvActual: rows.reduce((s, r) => s + r.dvActual, 0),
          },
        },
      });
    }
    if (here.altitude > apex.altitude) apex = { t, altitude: here.altitude };

    if (onPad) {
      const lift = dot(pushedWorld, up) / mass.mass;
      if (!live.clamped && lift > pull) {
        onPad = false;
      } else {
        live.consume(burns, dtFlight);
        t += dtFlight;
        const turn = spinRate * dtFlight;
        pos = [
          pos[0] * Math.cos(turn) - pos[1] * Math.sin(turn),
          pos[0] * Math.sin(turn) + pos[1] * Math.cos(turn),
          pos[2],
        ];
        vel = cross(spin, pos);
        attitude = padAttitude(pos);
        if (run.finished || run.error) {
          outcome = { kind: "flying", t };
          break;
        }
        continue;
      }
    }

    if (inOrbit) {
      outcome = {
        kind: "orbit",
        t,
        ...(body === home ? {} : { body: body.name }),
        apoapsis: orbit.apoapsis,
        periapsis: orbit.periapsis,
        inclination: orbit.inc,
      };
      break;
    }

    /*
     * A coast the pilot has handed over is carried along the conic, as far as
     * the next thing that wants a look: the pilot, a sample, a point of the
     * track, a periapsis, or a sphere of influence. The craft is taken to
     * have turned to where the pilot points it while it coasted.
     */
    if (coasting && !onPad && waiting && system) {
      if (!coast) {
        const seed = { t, body: body.name, pos, vel, until: t };
        coastSeeds.push(seed);
        coast = { seed, path: coastFor(input.coasts, seed) };
      }
      if (wanted) {
        attitude = normalizeQuat(
          multiply(
            rotationBetween(rotate(attitude, forward), wanted),
            attitude,
          ),
        );
        rate = ZERO;
      }
      const ahead =
        Math.min(
          nextAsk,
          full ? nextSample : Number.POSITIVE_INFINITY,
          nextTrack,
          periapsisDue ?? Number.POSITIVE_INFINITY,
          t + Math.max(untilCondition, 1),
          maxTime,
          t + LONGEST_COAST,
        ) - t;
      const step = Math.max(ahead, 1e-3);
      const from: State = { pos, vel };
      const supplied = coast.path;
      /* On a supplied coast the craft rides the provider's path for as far as it reaches, and the conic past its end. */
      const ride = (at: number): State =>
        (supplied && stateOnCoast(supplied, t + at)) ??
        coastOn(from, body.mu, at);
      /*
       * With the same coast supplied about the body it falls towards, the
       * craft passes into that body's sphere where the provider's path about
       * it says, and the provider's positions decide it rather than the conic
       * ones of the bodies.
       */
      const into = supplied?.about;
      const intoCoast = into && {
        t: supplied.t,
        body: into.body,
        states: into.states,
      };
      const intoSoi = into ? system.body(into.body)?.soi : undefined;
      const intoAt = (at: number) =>
        intoCoast ? stateOnCoast(intoCoast, t + at) : undefined;
      const inside = (at: number) => {
        const s = intoAt(at);
        return (
          s !== undefined && intoSoi !== undefined && length(s.pos) < intoSoi
        );
      };
      const ownSoi = system.body(body.name)?.soi ?? Number.POSITIVE_INFINITY;
      /* The step ends where the craft first leaves the sphere of influence or meets the ground, if it does either within it. */
      const leaves = (at: number) =>
        intoCoast
          ? inside(at) || length(ride(at).pos) > ownSoi
          : sphereAt(system, body.name, ride(at), t + at) !== body.name;
      const lands = (at: number) =>
        length(ride(at).pos) <= body.radius + floor();
      const crossing = leaves(step)
        ? { at: leaves, within: 0.05 }
        : lands(step)
          ? { at: lands, within: 0.01 }
          : undefined;
      const dt = crossing
        ? firstTrue(crossing.at, step, crossing.within)
        : step;
      const crossedInto = intoCoast && inside(dt) ? intoAt(dt) : undefined;
      const next = crossedInto ?? ride(dt);
      const entered = crossedInto
        ? (into?.body ?? body.name)
        : sphereAt(system, body.name, next, t + dt);
      pos = next.pos;
      vel = next.vel;
      t += dt;
      coast.seed.until = t;
      if (entered !== body.name) coast.seed.entered = entered;
      if (periapsisDue !== undefined && t >= periapsisDue - 1e-6)
        periapsisDue = undefined;
      if (entered !== body.name) {
        const left = body.name;
        if (crossedInto && intoCoast) {
          /* Already about the body entered, on the provider's path, which the craft rides on from here. */
          coast = {
            seed: { t, body: entered, pos, vel, until: t },
            path: intoCoast,
          };
        } else {
          coast = undefined;
          const moved = system.transform({ pos, vel }, left, entered, t);
          pos = moved.pos;
          vel = moved.vel;
        }
        enter(entered);
        periapsisDue = undefined;
        const inward = system.body(entered)?.parent === left;
        encounters.push({
          t,
          kind: "encounter",
          text: inward ? `Enter ${entered} SOI` : `Leave ${left} SOI`,
        });
        /* Where the craft comes closest to the body entered: on the provider's path when it rode one in, else on the conic. */
        const closestApproach = ():
          | { t: number; periapsis: number; speed: number }
          | undefined => {
          const onPath =
            crossedInto && intoCoast ? closestOnCoast(intoCoast, t) : undefined;
          if (onPath)
            return {
              t: onPath.t,
              periapsis: onPath.radius - body.radius,
              speed: onPath.speed,
            };
          const toPe = timeToPeriapsis({ pos, vel }, body.mu);
          if (toPe === undefined) return undefined;
          const closest = periapsisRadius({ pos, vel }, body.mu);
          const energy = dot(vel, vel) / 2 - body.mu / length(pos);
          return {
            t: t + toPe,
            periapsis: closest - body.radius,
            speed: Math.sqrt(2 * energy + (2 * body.mu) / closest),
          };
        };
        const approach = inward ? closestApproach() : undefined;
        if (approach) {
          periapsisDue = approach.t;
          arrival ??= { body: entered, ...approach };
        }
        /* The pilot looks again on the far side, and the moment is sampled. */
        nextAsk = t;
        nextSample = t;
        nextTrack = t;
      }
      const after = geo(pos, t);
      if (after.altitude <= floor()) {
        outcome = {
          kind: "impact",
          t,
          latitude: after.latitude,
          longitude: after.longitude,
          speed: length(sub(vel, cross(spin, pos))),
          ...(body === home ? {} : { body: body.name }),
        };
        break;
      }
      continue;
    }

    /* A step flown here, burning, in air or with the pilot looking, ends the coast under way. */
    coast = undefined;
    const dt = coasting ? Math.max(dtFlight, 0.5) : dtFlight;
    live.consume(burns, dt);
    vel = add(vel, scale(add(felt, gravity), dt));
    pos = add(pos, scale(vel, dt));
    if (dynamic && !coasting) {
      rate = advanceRate(
        rate,
        mass.inertia,
        invertSymmetric(mass.inertia),
        torque,
        dt,
      );
      attitude = integrateBodyRate(attitude, rate, dt);
    }
    if (!dynamic && wanted && !coasting) {
      attitude = normalizeQuat(
        multiply(rotationBetween(rotate(attitude, forward), wanted), attitude),
      );
      rate = ZERO;
    }
    t += dt;

    const after = geo(pos, t);
    if (
      after.altitude <= 0 ||
      (after.altitude <= floor() && dot(vel, pos) < 0)
    ) {
      outcome = {
        kind: "impact",
        t,
        latitude: after.latitude,
        longitude: after.longitude,
        speed: length(sub(vel, cross(spin, pos))),
        ...(body === home ? {} : { body: body.name }),
      };
      break;
    }
  }

  /* The arrival is marked where the craft would pass its periapsis on the path it came in on, if the run got that far. */
  if (arrival && arrival.t <= t)
    encounters.push({
      t: arrival.t,
      kind: "encounter",
      text: `${arrival.body} periapsis`,
      height: arrival.periapsis,
    });
  const end = geo(pos, t);
  if (track.at(-1)?.t !== t) track.push(point(t, end));
  let attitudeHeldFrom: number | undefined;
  if (models.any) {
    const last = orbitOf(pos, vel, body.mu, body.radius, t);
    const closed = last.ecc < 1 && last.sma > 0;
    const period = closed
      ? 2 * Math.PI * Math.sqrt(last.sma ** 3 / body.mu)
      : 3_600;
    let until = t;
    /*
     * The models run on past a flight that ends in orbit, along that orbit with
     * the attitude it had, as nothing steers the craft there, until a marked
     * condition begins or the coast's horizon passes.
     */
    if (full && outcome?.kind === "orbit" && closed) {
      attitudeHeldFrom = t;
      const horizon = t + Math.min(COAST_HORIZON, COAST_ORBITS * period);
      const coastStep = (at: number, state: State): ModelStep => ({
        t: at,
        body: body.name,
        altitude: length(state.pos) - body.radius,
        star: system?.star(body.name, state.pos, at),
        attitude,
        steering: 0,
        onPad: false,
        felt: 0,
      });
      let state: State = { pos, vel };
      models.advance(live, coastStep(t, state), t - modelledTo, true);
      for (until = t; until < horizon && !models.marked; ) {
        const next = Math.min(until + RESOURCE_COAST_STEP, horizon);
        state = coastOn(state, body.mu, next - until);
        models.advance(live, coastStep(next, state), next - until, true);
        until = next;
      }
    }
    /* A closed orbit's period takes a whole orbit's sunlight and shadow into the rate a resource falls at past the end. */
    models.project(until, period);
  }

  return {
    run: 0,
    weight: 0,
    draws: {},
    track,
    samples,
    stages,
    apex,
    outcome: outcome ?? { kind: "flying", t },
    steps: plan.steps.map((step) => ({
      stepId: step.id,
      covered: run.covers.has(step.id),
      reachedAt: run.reached.get(step.id),
    })),
    events: [...run.events, ...encounters, ...models.events].sort(
      (a, b) => a.t - b.t,
    ),
    ...(arrival ? { arrival } : {}),
    ...(models.series.length > 0 ? { resources: models.series } : {}),
    ...(attitudeHeldFrom !== undefined ? { attitudeHeldFrom } : {}),
    ...(coastSeeds.length > 0 ? { coasts: coastSeeds } : {}),
    departedAt,
    maxAngleOfAttack,
    error,
  };
}
