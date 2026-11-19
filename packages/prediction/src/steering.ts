import { clamp, cross, dot, length, scale, type Vec3 } from "./math";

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
