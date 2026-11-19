import { airAt, KPA_PER_ATM } from "./body";
import { G0, LiveCraft } from "./liveCraft";
import {
  add,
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
import type {
  AeroModel,
  Pilot,
  PilotAttitude,
  PilotCommand,
  PilotState,
} from "./providers";
import { holdAttitude, newHold } from "./steering";
import type {
  PredictedSample,
  PredictedStageDv,
  PredictionInput,
  PredictionRun,
  RunOutcome,
  StageMark,
} from "./types";

export interface SimulateOptions {
  aero: AeroModel;
  pilot: Pilot;
  /** Multiplies the aero model's forces and torques. 1 is the model's own. */
  aeroScale?: number;
  /** Seconds per step while the craft is under thrust or in air. */
  dt?: number;
  /** Seconds of flight after which a run that has neither come down nor settled into orbit ends as still flying. */
  maxTime?: number;
  /** Seconds between samples. */
  sampleInterval?: number;
  /**
   * `"dynamic"` turns the craft by the torques on it. `"commanded"` points it
   * wherever the pilot asks at once and models no rotation, which leaves out
   * every loss from a craft that does not hold its heading.
   */
  attitude?: "dynamic" | "commanded";
}

/** Dynamic pressure, in kPa, above which the air is taken to press on the craft for judging whether it holds its path. */
const PRESSING = 5;
/** Degrees off its path at which a craft counts as having left it. */
const DEPARTED = 30;

interface Orbit {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  apoapsis: number;
  periapsis: number;
  timeToApoapsis: number | undefined;
}

function orbitOf(pos: Vec3, vel: Vec3, mu: number, radius: number): Orbit {
  const r = length(pos);
  const h = cross(pos, vel);
  const hMag = length(h);
  const sma = -mu / (dot(vel, vel) - (2 * mu) / r);
  const eVec = sub(scale(cross(vel, h), 1 / mu), scale(pos, 1 / r));
  const ecc = length(eVec);
  const node: Vec3 = [-h[1], h[0], 0];
  const nodeMag = length(node);
  const lan = nodeMag > 0 ? Math.atan2(node[1], node[0]) / DEG : 0;
  let argPe = 0;
  if (nodeMag > 0 && ecc > 1e-9) {
    argPe = Math.acos(clamp(dot(node, eVec) / (nodeMag * ecc), -1, 1)) / DEG;
    if (eVec[2] < 0) argPe = 360 - argPe;
  }
  let timeToApoapsis: number | undefined;
  if (ecc < 1 && sma > 0) {
    const cosNu = ecc > 1e-9 ? clamp(dot(eVec, pos) / (ecc * r), -1, 1) : 1;
    let nu = Math.acos(cosNu);
    if (dot(pos, vel) < 0) nu = 2 * Math.PI - nu;
    const E =
      2 *
      Math.atan2(
        Math.sqrt(1 - ecc) * Math.sin(nu / 2),
        Math.sqrt(1 + ecc) * Math.cos(nu / 2),
      );
    const M = E - ecc * Math.sin(E);
    const turn = 2 * Math.PI;
    timeToApoapsis =
      ((((Math.PI - M) % turn) + turn) % turn) / Math.sqrt(mu / sma ** 3);
  }
  return {
    sma,
    ecc,
    inc: hMag > 0 ? Math.acos(clamp(h[2] / hMag, -1, 1)) / DEG : 0,
    lan: ((lan % 360) + 360) % 360,
    argPe,
    apoapsis: ecc < 1 ? sma * (1 + ecc) - radius : Number.POSITIVE_INFINITY,
    periapsis: sma * (1 - ecc) - radius,
    timeToApoapsis,
  };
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
 * Flies the craft once from the pad: a rigid body over a turning, round body,
 * under gravity, its engines, the aero model and the pilot. It stops when the
 * craft comes down to the body's datum, settles into an orbit clear of the
 * air, or `maxTime` passes.
 */
export async function simulate(
  input: PredictionInput,
  options: SimulateOptions,
): Promise<PredictionRun> {
  const { craft, body, launch, plan } = input;
  const dtFlight = options.dt ?? 0.02;
  const maxTime = options.maxTime ?? 3_600;
  const sampleEvery = options.sampleInterval ?? 0.5;
  const aeroScale = options.aeroScale ?? 1;
  const dynamic = (options.attitude ?? "dynamic") === "dynamic";
  const depth = body.atmosphere?.depth ?? 0;
  const spinRate = (2 * Math.PI) / body.rotationPeriod;
  const spin: Vec3 = [0, 0, spinRate];

  const live = new LiveCraft(craft);
  const run = options.pilot.begin(plan.steps);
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
  const geo = (p: Vec3, time: number) => {
    const r = length(p);
    const lon = Math.atan2(p[1], p[0]) / DEG - (spinRate * time) / DEG;
    return {
      latitude: Math.asin(p[2] / r) / DEG,
      longitude: ((((lon + 180) % 360) + 360) % 360) - 180,
      altitude: r - body.radius,
    };
  };

  const r0 = body.radius + launch.altitude;
  let pos: Vec3 = [
    r0 * Math.cos(launch.latitude * DEG) * Math.cos(launch.longitude * DEG),
    r0 * Math.cos(launch.latitude * DEG) * Math.sin(launch.longitude * DEG),
    r0 * Math.sin(launch.latitude * DEG),
  ];
  let vel: Vec3 = cross(spin, pos);
  let attitude = padAttitude(pos);
  let rate: Vec3 = ZERO;
  let t = 0;
  let onPad = true;
  let command: PilotCommand = { throttle: 0 };
  let nextAsk = 0;
  let nextSample = 0;
  const hold = newHold();
  let control: Vec3 = ZERO;

  const samples: PredictedSample[] = [];
  const stages: StageMark[] = [];
  let apex = { t: 0, altitude: launch.altitude };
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
    const air = airAt(body, here.altitude);
    const pressureAtm = air.pressure / KPA_PER_ATM;
    const airVel = sub(vel, cross(spin, pos));
    const airSpeed = length(airVel);
    const q = 0.0005 * air.density * airSpeed * airSpeed;
    const mach = air.soundSpeed > 0 ? airSpeed / air.soundSpeed : 0;
    const mass = live.massProperties();
    const orbit = orbitOf(pos, vel, body.mu, body.radius);
    const nose = rotate(attitude, forward);
    const pitchNow = Math.asin(clamp(dot(nose, up), -1, 1)) / DEG;
    const headingNow =
      (((Math.atan2(dot(nose, east), dot(nose, north)) / DEG) % 360) + 360) %
      360;
    const verticalSpeed = dot(vel, up);
    const available = live
      .burns(1, pressureAtm)
      .reduce((s, b) => s + b.thrust, 0);

    if (t >= nextAsk && !run.finished && !run.error) {
      const state: PilotState = {
        t,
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
        pressure: air.pressure,
        dynamicPressure: q,
        heading: headingNow,
        pitch: pitchNow,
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
      for (let i = 0; i < (command.stage ?? 0); i++) {
        const fired = live.fireStage();
        if (fired) stages.push(live.mark(t, here, fired));
      }
      if (command.parachutes) live.armParachutes();
    }
    if (run.error && !error) error = run.error;
    const throttle =
      run.error || run.finished ? 0 : clamp(command.throttle, 0, 1);

    live.updateParachutes(pressureAtm, here.altitude);
    if (live.shapeVersion !== shape) {
      shape = live.shapeVersion;
      config = options.aero.configure(live.aeroParts());
    }

    const burns = live.burns(throttle, pressureAtm);
    const thrustNow = burns.reduce((s, b) => s + b.thrust, 0);
    const flowNow = burns.reduce((s, b) => s + b.massFlow, 0);

    const wanted =
      command.attitude && !run.error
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
    for (const s of live.aeroParts()) {
      const wheel = s.part.reactionWheel;
      if (!wheel) continue;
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
    const gravity = scale(up, -body.mu / dot(pos, pos));
    const felt = scale(pushedWorld, 1 / mass.mass);

    if (t >= nextSample) {
      nextSample += sampleEvery;
      const key = `${live.stage}:${mass.mass.toFixed(6)}:${pressureAtm.toFixed(4)}`;
      if (dvCache?.key !== key)
        dvCache = { key, rows: live.remainingDv(pressureAtm) };
      const rows = dvCache.rows;
      samples.push({
        t,
        flight: {
          latitude: here.latitude,
          longitude: here.longitude,
          altitudeAsl: here.altitude,
          verticalSpeed,
          surfaceSpeed: airSpeed,
          orbitalSpeed: length(vel),
          gForce: onPad ? 1 : length(felt) / G0,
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
      if (!live.clamped && lift > body.mu / dot(pos, pos)) {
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

    if (
      !inAir &&
      here.altitude > depth &&
      orbit.periapsis > depth &&
      orbit.ecc < 1 &&
      (run.finished || run.error || available <= 0)
    ) {
      outcome = {
        kind: "orbit",
        t,
        apoapsis: orbit.apoapsis,
        periapsis: orbit.periapsis,
        inclination: orbit.inc,
      };
      break;
    }

    const dt = coasting ? Math.max(dtFlight, 0.5) : dtFlight;
    live.consume(burns, dt);
    vel = add(vel, scale(add(felt, gravity), dt));
    pos = add(pos, scale(vel, dt));
    if (dynamic && !coasting) {
      const momentum = mulMatVec(mass.inertia, rate);
      const spinUp = mulMatVec(
        invertSymmetric(mass.inertia),
        sub(torque, cross(rate, momentum)),
      );
      rate = add(rate, scale(spinUp, dt));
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
    if (after.altitude <= 0) {
      outcome = {
        kind: "impact",
        t,
        latitude: after.latitude,
        longitude: after.longitude,
        speed: length(sub(vel, cross(spin, pos))),
      };
      break;
    }
  }

  return {
    aeroScale,
    samples,
    stages,
    apex,
    outcome: outcome ?? { kind: "flying", t },
    steps: plan.steps.map((step) => ({
      stepId: step.id,
      covered: run.covers.has(step.id),
      reachedAt: run.reached.get(step.id),
    })),
    events: [...run.events],
    departedAt,
    maxAngleOfAttack,
    error,
  };
}
