import { chutesOf } from "./aero/resolve";
import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import {
  add,
  clamp,
  cross,
  DEG,
  dot,
  length,
  normalize,
  rotate,
  scale,
  sub,
  type Vec3,
  ZERO,
} from "./math";
import type { AeroModel } from "./providers";
import type { PredictionCraft } from "./types";

/** Degrees of angle of attack the craft's lift is read at, unless a caller gives another. */
const PROBE_ATTACK = 3;
/** Speed in m/s and air density in kg/m³ the lift is read at. Its place does not move with either. */
const PROBE_SPEED = 100;
const PROBE_DENSITY = 1.225;
const flowAt = (velocity: Vec3, centreOfMass: Vec3, partMass: number[]) => ({
  velocity,
  angularVelocity: ZERO,
  centreOfMass,
  density: PROBE_DENSITY,
  pressure: 101.325,
  mach: PROBE_SPEED / 340,
  partMass,
});

/**
 * Where the craft's mass, thrust and lift act, in the craft's frame, and what
 * the three say of its balance.
 */
export interface Balance {
  centreOfMass: Vec3;
  /** The thrust-weighted mean of every engine's thrust position. Absent for a craft with no engine. */
  centreOfThrust?: Vec3;
  /** The place the air's force on the craft acts at a small angle of attack. Absent when the air gives it no force. */
  centreOfLift?: Vec3;
  /** The way the engines' thrust pushes the craft, a unit vector in the craft's frame. Absent for a craft with no engine. */
  thrustDirection?: Vec3;
  /** The way the air's force across the craft's path pushes it, a unit vector in the craft's frame. Absent unless that force is at least a quarter of the air's whole force on the craft. */
  liftDirection?: Vec3;
  /** Metres the centre of lift is behind the centre of mass along the craft's nose. Negative when it is ahead. */
  liftBehind?: number;
  /** Metres from the centre of mass to the line of the engines' thrust. */
  thrustOffset?: number;
  /** The turn the engines' thrust at full throttle puts on the craft, in kN·m, positive nose-up. Absent for a craft that points straight up, which has no nose-up. */
  thrustMoment?: number;
  /** True for a craft whose nose is level with the ground it is built on, which pitches about a lateral axis. */
  plane: boolean;
}

/**
 * The balance of the craft as built: the centre of mass from its parts, the
 * centre of thrust from its engines, and the centre of lift from the aero
 * model (stock unless one is given), as the place the air's whole force on the craft acts when it
 * meets it at `attack` degrees of angle of attack from ahead.
 *
 * Positions and directions are in the frame the craft's parts are given in.
 * A craft built in the Spaceplane Hangar (`hangar`) has its nose along the
 * root part's +Y and its up along the root part's -Z, so a plane's lift is
 * read against those axes whatever the root part's own turn.
 */
export function balanceOf(
  craft: PredictionCraft,
  attack = PROBE_ATTACK,
  hangar = false,
  { model: aero, data }: { model: AeroModel; data?: unknown } = {
    model: stockAero,
  },
): Balance | undefined {
  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  if (!root || craft.parts.length === 0) return undefined;
  const live = new LiveCraft(craft, chutesOf(aero, data));
  const mass = live.massProperties();
  const com = mass.centreOfMass;
  const nose = normalize(rotate(root.rotation, [0, 1, 0]));
  const plane = hangar || Math.abs(nose[1]) < 0.9;
  /* The way the craft's nose tips, perpendicular to the nose: up for a plane, any side for a rocket. */
  const up: Vec3 = hangar
    ? normalize(rotate(root.rotation, [0, 0, -1]))
    : plane
      ? [0, 1, 0]
      : [1, 0, 0];
  const lateral = normalize(cross(nose, up));

  let thrust = 0;
  let where: Vec3 = ZERO;
  let push: Vec3 = ZERO;
  let moment: Vec3 = ZERO;
  for (const part of craft.parts) {
    const e = part.engine;
    if (!e) continue;
    const at = add(part.position, rotate(part.rotation, e.thrustPosition));
    const force = scale(
      normalize(rotate(part.rotation, e.thrustDirection)),
      e.maxThrust * e.thrustLimiter,
    );
    const size = length(force);
    thrust += size;
    where = add(where, scale(at, size));
    push = add(push, force);
    moment = add(moment, cross(sub(at, com), force));
  }

  const cot = thrust > 0 ? scale(where, 1 / thrust) : undefined;
  const velocity = add(
    scale(nose, PROBE_SPEED * Math.cos(attack * DEG)),
    scale(up, -PROBE_SPEED * Math.sin(attack * DEG)),
  );
  const config = aero.configure(live.aeroParts(), data);
  const flow = flowAt(velocity, com, mass.partMass);
  const force = config.loads(flow)?.force ?? ZERO;
  const col = config.centreOfLift?.(flow);

  const pushed = length(push);
  /* The part of the air's force across the craft's path, which is what lifts it. */
  const path = normalize(
    add(
      scale(nose, Math.cos(attack * DEG)),
      scale(up, -Math.sin(attack * DEG)),
    ),
  );
  const across = sub(force, scale(path, dot(force, path)));
  return {
    centreOfMass: com,
    ...(cot ? { centreOfThrust: cot } : {}),
    ...(col ? { centreOfLift: col } : {}),
    ...(pushed > 0 ? { thrustDirection: normalize(push) } : {}),
    ...(isLift(across, force) ? { liftDirection: normalize(across) } : {}),
    ...(col ? { liftBehind: dot(sub(com, col), nose) } : {}),
    ...(pushed > 0
      ? {
          thrustOffset: length(moment) / pushed,
          ...(plane
            ? { thrustMoment: clamp(dot(moment, lateral), -1e9, 1e9) }
            : {}),
        }
      : {}),
    plane,
  };
}

/**
 * True when the air's force across the craft's path is at least a quarter of
 * its whole force on the craft. Fins and wings pass (a finned rocket reads
 * about half, a plane more); a bare rocket body's sideways force at a few
 * degrees reads under a tenth, and the game draws no lift for it.
 */
function isLift(across: Vec3, force: Vec3): boolean {
  const side = length(across);
  return side > 1e-9 && side >= 0.25 * length(force);
}
