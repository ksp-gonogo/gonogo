import {
  add,
  clamp,
  cross,
  DEG,
  dot,
  normalize,
  rotate,
  scale,
  sub,
  type Vec3,
} from "./math";
import type { CraftPart, PartGimbal } from "./types";

/** Seconds between the game's own steps, over each of which a gimbal closes its fraction of the swing asked of it. */
const GAME_STEP = 0.02;

/** How far each engine's gimbal is turned about its two axes, as the sine of the angle, by the engine's part id. Only an engine that takes time to swing has one. */
export type GimbalSwings = Record<string, readonly [number, number]>;

/** An engine burning now, where its thrust acts and how its gimbal steers it, in the craft's frame. */
export interface SteeredEngine {
  id: string;
  /** In kN. */
  thrust: number;
  /** Where the thrust acts with the gimbal centred. */
  at: Vec3;
  /** The point the gimbal turns the thrust about, from the craft's centre of mass. */
  arm: Vec3;
  /** The way the thrust pushes with the gimbal centred. */
  straight: Vec3;
  /** How far ahead of the centre of mass the pivot is, along the nose. Negative behind it. */
  lever: number;
  x: Vec3;
  y: Vec3;
  gimbal: PartGimbal;
}

/** The gimbal of an engine known only by its range: the same each way about any axis, with nothing holding it back. */
const evenGimbal = (range: number, x: Vec3, y: Vec3): PartGimbal => ({
  axisX: x,
  axisY: y,
  rangeX: { positive: range, negative: range },
  rangeY: { positive: range, negative: range },
  limiter: 1,
  locked: false,
});

/** The engine of `part` as the craft steers with it. `a` and `b` are the two axes across `forward`. */
export function steeredEngine(
  part: CraftPart,
  thrust: number,
  centreOfMass: Vec3,
  forward: Vec3,
  a: Vec3,
  b: Vec3,
): SteeredEngine {
  const engine = part.engine;
  const placed = (v: Vec3) => add(part.position, rotate(part.rotation, v));
  const at = placed(engine?.thrustPosition ?? [0, 0, 0]);
  const pivot = engine?.gimbalPosition ? placed(engine.gimbalPosition) : at;
  const arm = sub(pivot, centreOfMass);
  const own = engine?.gimbal;
  return {
    id: part.id,
    thrust,
    at,
    arm,
    straight: normalize(
      rotate(part.rotation, engine?.thrustDirection ?? [0, 1, 0]),
    ),
    lever: dot(arm, forward),
    x: own ? rotate(part.rotation, own.axisX) : a,
    y: own ? rotate(part.rotation, own.axisY) : b,
    gimbal: own ?? evenGimbal(engine?.gimbalRange ?? 0, a, b),
  };
}

/**
 * How far the gimbal turns about its two axes, as the sine of the angle, when
 * the craft is asked to turn about `turn`, whose length is how much of the
 * control is used. The sine follows the control in proportion, which the small
 * angles a gimbal turns through make as good as the angle doing so. An engine ahead of the centre of mass swings the other way.
 */
function swingFor(engine: SteeredEngine, turn: Vec3): [number, number] {
  const { gimbal, lever, x, y } = engine;
  if (gimbal.locked) return [0, 0];
  const side = lever < 0 ? -1 : 1;
  const about = (axis: Vec3, range: PartGimbal["rangeX"]) => {
    const share = clamp(side * dot(turn, axis), -1, 1);
    const most = share > 0 ? range.positive : range.negative;
    return share * Math.sin(most * gimbal.limiter * DEG);
  };
  return [about(x, gimbal.rangeX), about(y, gimbal.rangeY)];
}

/** What a swing adds to the way the thrust pushes. */
const pushed = (
  { x, y, straight }: SteeredEngine,
  [aboutX, aboutY]: readonly [number, number],
): Vec3 =>
  add(scale(cross(x, straight), aboutX), scale(cross(y, straight), aboutY));

/** The torque, in kN·m, a full control about `axis` gives through the gimbal: the mean of the two ways where they differ. */
export function gimbalAuthority(engine: SteeredEngine, axis: Vec3): number {
  const { x, y, lever, thrust } = engine;
  const oneWay = (turn: Vec3) => {
    const [aboutX, aboutY] = swingFor(engine, turn);
    return Math.abs(aboutX * dot(x, axis) + aboutY * dot(y, axis));
  };
  return (
    (thrust * Math.abs(lever) * (oneWay(axis) + oneWay(scale(axis, -1)))) / 2
  );
}

/**
 * The thrust, in kN, of an engine whose craft is asked to turn about `turn`,
 * `dt` seconds after the last step. `swings` holds what a gimbal that takes
 * time to swing had reached, and is given what it reaches now.
 */
export function steeredThrust(
  engine: SteeredEngine,
  turn: Vec3,
  swings: GimbalSwings,
  dt: number,
): Vec3 {
  const { gimbal, straight, thrust, id } = engine;
  let swing = swingFor(engine, turn);
  if (gimbal.responseSpeed !== undefined && !gimbal.locked) {
    const [wasX, wasY] = swings[id] ?? [0, 0];
    const closed =
      1 -
      (1 - clamp(gimbal.responseSpeed * GAME_STEP, 0, 1)) ** (dt / GAME_STEP);
    swing = [
      wasX + (swing[0] - wasX) * closed,
      wasY + (swing[1] - wasY) * closed,
    ];
    swings[id] = swing;
  }
  return scale(normalize(add(straight, pushed(engine, swing))), thrust);
}
