import type { Quat, Vec3 } from "./math";
import type { CraftPart, PartEngine, PredictionCraft } from "./types";

/*
 * The game gives a craft's parts in its own left-handed frame, and a run flies
 * them in a right-handed one. The two differ in the sign of Z, so each of
 * these goes either way.
 */

/** A place or a direction of a part's frame or the craft's, carried between the game's frame and a run's. */
export const flipped = (v: Vec3): Vec3 => [v[0], v[1], 0 - v[2]];

/** A torque, a rate of turn or an axis turned about, carried between the game's frame and a run's. */
export const flippedTurn = (v: Vec3): Vec3 => [0 - v[0], 0 - v[1], v[2]];

const flippedQuat = (q: Quat): Quat => [0 - q[0], 0 - q[1], q[2], q[3]];

const flippedInertia = ([xx, yy, zz, xy, xz, yz]: readonly number[]) => [
  xx,
  yy,
  zz,
  xy,
  0 - xz,
  0 - yz,
];

function flippedEngine(engine: PartEngine): PartEngine {
  return {
    ...engine,
    ...(engine.gimbalPosition
      ? { gimbalPosition: flipped(engine.gimbalPosition) }
      : {}),
    ...(engine.gimbal
      ? {
          gimbal: {
            ...engine.gimbal,
            axisX: flippedTurn(engine.gimbal.axisX),
            axisY: flippedTurn(engine.gimbal.axisY),
          },
        }
      : {}),
    thrustPosition: flipped(engine.thrustPosition),
    thrustDirection: flipped(engine.thrustDirection),
  };
}

function flippedPart(p: CraftPart): CraftPart {
  const { engine, otherMode, rcs, wheel, centreOfMassOffset, inertia } = p;
  return {
    ...p,
    position: flipped(p.position),
    rotation: flippedQuat(p.rotation),
    ...(centreOfMassOffset
      ? { centreOfMassOffset: flipped(centreOfMassOffset) }
      : {}),
    ...(inertia ? { inertia: flippedInertia(inertia) } : {}),
    ...(engine
      ? {
          engine: flippedEngine(engine),
        }
      : {}),
    ...(otherMode ? { otherMode: flippedEngine(otherMode) } : {}),
    ...(rcs
      ? {
          rcs: rcs.map((r) => ({
            ...r,
            thrusterDirections: r.thrusterDirections.map(flipped),
          })),
        }
      : {}),
    ...(wheel ? { wheel: { ...wheel, centre: flipped(wheel.centre) } } : {}),
  };
}

/* Every run of a prediction flies the same craft, so each is converted once. */
const converted = new WeakMap<PredictionCraft, PredictionCraft>();

/**
 * The craft in a run's frame, from the craft as the game gives it. What only
 * the air and the heat read of a part stays in the game's frame, since the
 * aero models and the heating work in it and are given the game's own parts.
 */
export function inRunFrame(craft: PredictionCraft): PredictionCraft {
  let own = converted.get(craft);
  if (!own) {
    own = { ...craft, parts: craft.parts.map(flippedPart) };
    converted.set(craft, own);
  }
  return own;
}
