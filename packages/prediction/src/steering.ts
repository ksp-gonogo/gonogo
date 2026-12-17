import type { MassProperties } from "./liveCraft";
import {
  clamp,
  cross,
  DEG,
  dot,
  length,
  type Mat3,
  mulMatVec,
  scale,
  type Vec3,
} from "./math";

/** Seconds the hold allows itself to stop a turn in, which caps how fast it turns. */
const STOPPING_TIME = 2;
/** Natural frequency of the torque loop, for a two second settling time. */
const LOOP_RATE = 2;

/** One axis of the hold: the turn rate it carries from step to step. */
interface AxisMemory {
  integral: number;
}

/** What the hold remembers between steps. Made by {@link newHold}. */
export interface HoldMemory {
  a: AxisMemory;
  b: AxisMemory;
  roll: AxisMemory;
}

export const newHold = (): HoldMemory => ({
  a: { integral: 0 },
  b: { integral: 0 },
  roll: { integral: 0 },
});

function axis(
  memory: AxisMemory,
  rate: number,
  targetRate: number,
  inertia: number,
  authority: number,
  dt: number,
): number {
  if (authority <= 0) return 0;
  const error = targetRate - rate;
  const wanted =
    inertia * (2 * LOOP_RATE * error + LOOP_RATE * LOOP_RATE * memory.integral);
  const out = clamp(wanted / authority, -1, 1);
  /* The integral holds while the control is against its stop, so it does not wind up. */
  if (Math.abs(wanted) < authority) memory.integral += error * dt;
  return out;
}

/** Degrees off its direction a craft's nose may be for a script to roll it. */
const ROLL_WITHIN = 5;

/** A loop's integral, and whether it has run before, since its first pass adds nothing to it. */
interface Loop {
  integral: number;
  run: boolean;
}

interface ScriptAxis {
  rate: Loop;
  torque: Loop;
}

/** What a script's hold remembers between steps, and which setting of the steering it is for. Made by {@link newScriptHold}. */
export interface ScriptHoldMemory {
  set: number | undefined;
  a: ScriptAxis;
  b: ScriptAxis;
  roll: ScriptAxis;
}

const newLoop = (): Loop => ({ integral: 0, run: false });
const newScriptAxis = (): ScriptAxis => ({
  rate: newLoop(),
  torque: newLoop(),
});

export const newScriptHold = (set?: number): ScriptHoldMemory => ({
  set,
  a: newScriptAxis(),
  b: newScriptAxis(),
  roll: newScriptAxis(),
});

/*
 * One pass of a proportional and integral loop whose answer stays within
 * `most` either way. At its limit the integral is what the proportional part
 * leaves of it, so a loop held at its limit comes off it as soon as the error
 * falls. `unwinds` doubles the integral's gain while it opposes the error.
 */
function pass(
  loop: Loop,
  error: number,
  gains: { p: number; i: number; unwinds?: boolean },
  most: number,
  dt: number,
): number {
  const gain =
    gains.unwinds && Math.sign(error) !== Math.sign(loop.integral)
      ? 2 * gains.i
      : gains.i;
  const proportional = gains.p * error;
  if (loop.run) loop.integral += error * dt * gain;
  loop.run = true;
  const answer = clamp(proportional + loop.integral, -most, most);
  if (Math.abs(proportional + loop.integral) > most)
    loop.integral = answer - clamp(proportional, -most, most);
  return answer;
}

function scriptAxis(
  axis: ScriptAxis,
  /** Radians still to turn, or `undefined` to stop turning. */
  turn: number | undefined,
  rate: number,
  inertia: number,
  authority: number,
  dt: number,
): number {
  if (authority <= 0) return 0;
  let wanted = 0;
  if (turn === undefined) axis.rate = newLoop();
  else
    wanted = pass(
      axis.rate,
      turn,
      { p: 1, i: 0.1, unwinds: true },
      (authority * STOPPING_TIME) / inertia,
      dt,
    );
  const gain = 2 * LOOP_RATE * inertia;
  return (
    pass(axis.torque, wanted - rate, { p: gain, i: gain }, authority, dt) /
    authority
  );
}

/**
 * The inertia a script's steering believes the craft has about `a`, `b` and
 * its nose, in t·m². It is right about the pitch axis. About the other two it
 * takes each part's own inertia with those axes exchanged, the nose for the
 * top, so a craft of one shape all round reads lighter in yaw than in pitch
 * and heavier in roll than it is.
 *
 * All vectors are unit vectors in the craft's frame.
 */
export function scriptInertia(
  mass: Pick<MassProperties, "inertia" | "partInertia">,
  forward: Vec3,
  top: Vec3,
  a: Vec3,
  b: Vec3,
): { a: number; b: number; roll: number } {
  const right = cross(forward, top);
  const about = (m: Mat3, v: Vec3) => dot(v, mulMatVec(m, v));
  const placed = (v: Vec3) =>
    about(mass.inertia, v) - about(mass.partInertia, v);
  const pitch = about(mass.inertia, right);
  const yaw = placed(top) + about(mass.partInertia, forward);
  const across = (v: Vec3) =>
    dot(v, right) ** 2 * pitch + dot(v, top) ** 2 * yaw;
  return {
    a: across(a),
    b: across(b),
    roll: placed(forward) + about(mass.partInertia, top),
  };
}

/**
 * The attitude hold a script steers with. It turns the craft about each
 * axis toward the target no faster than the craft can stop within two seconds,
 * as {@link holdAttitude} does, with an integral on the turn still to make, so
 * it leans into air that pushes the nose aside. It rolls the craft by
 * `rollTurn` radians about its nose, and only while the nose is close to the
 * target.
 *
 * The frame, units and answer are those of {@link holdAttitude}.
 */
export function scriptHoldAttitude(
  memory: ScriptHoldMemory,
  forward: Vec3,
  a: Vec3,
  b: Vec3,
  target: Vec3,
  rollTurn: number,
  rate: Vec3,
  inertia: { a: number; b: number; roll: number },
  authority: { a: number; b: number; roll: number },
  dt: number,
): Vec3 {
  const ahead = dot(target, forward);
  const about = (axis: Vec3) =>
    Math.atan2(dot(target, cross(axis, forward)), ahead);
  const off = Math.atan2(length(cross(forward, target)), ahead);
  return [
    scriptAxis(memory.a, about(a), dot(rate, a), inertia.a, authority.a, dt),
    scriptAxis(memory.b, about(b), dot(rate, b), inertia.b, authority.b, dt),
    scriptAxis(
      memory.roll,
      off <= ROLL_WITHIN * DEG ? rollTurn : undefined,
      dot(rate, forward),
      inertia.roll,
      authority.roll,
      dt,
    ),
  ];
}

/**
 * An attitude hold of the kind an autopilot or a steady hand flies: it turns
 * the craft toward the target no faster than the craft's control torque can
 * stop within two seconds, and asks for torque in proportion to the turn rate
 * it is short of. It knows the craft's control torque and inertia and nothing
 * of the air, so a craft the air overpowers is held against its stops.
 *
 * All vectors are in the craft's frame. `a` and `b` are the two axes across
 * `forward`. Inertias are in t·m², torques in kN·m and rates in rad/s. The
 * answer is the control about `a`, `b` and `forward`, each -1 to 1.
 */
export function holdAttitude(
  memory: HoldMemory,
  forward: Vec3,
  a: Vec3,
  b: Vec3,
  target: Vec3 | undefined,
  rate: Vec3,
  inertia: { a: number; b: number; roll: number },
  authority: { a: number; b: number; roll: number },
  dt: number,
): Vec3 {
  let turn: Vec3 = [0, 0, 0];
  if (target) {
    const across = cross(forward, target);
    const sine = length(across);
    const angle = Math.atan2(sine, dot(forward, target));
    /* Pointing dead away from the target has no single way round, so the hold picks `a`. */
    turn = sine > 1e-9 ? scale(across, angle / sine) : scale(a, angle);
  }
  const want = (component: number, i: number, t: number) => {
    const most = (t * STOPPING_TIME) / i;
    return clamp(component, -most, most);
  };
  return [
    axis(
      memory.a,
      dot(rate, a),
      want(dot(turn, a), inertia.a, authority.a),
      inertia.a,
      authority.a,
      dt,
    ),
    axis(
      memory.b,
      dot(rate, b),
      want(dot(turn, b), inertia.b, authority.b),
      inertia.b,
      authority.b,
      dt,
    ),
    axis(memory.roll, dot(rate, forward), 0, inertia.roll, authority.roll, dt),
  ];
}
