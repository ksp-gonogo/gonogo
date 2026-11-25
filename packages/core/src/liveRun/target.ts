import type {
  PredictedSample,
  PredictionVessel,
  SolarSystem,
  Vec3,
} from "@ksp-gonogo/prediction";
import {
  type SystemBodies,
  TargetKind,
  type VesselTarget,
} from "@ksp-gonogo/sitrep-sdk";
import type {
  LiveRunTarget,
  TargetColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";

export {
  type TargetColumns,
  targetAtColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";

import { num } from "../planning/editorAdapter";
import { reasons } from "./reasons";

/** What the run flies against: the target as the provider is asked for it, or why it cannot be. */
export type TargetAsk =
  | { none: true }
  | { notKnown: string }
  | {
      id: string;
      /** A craft the provider is asked for, on its orbit. */
      vessel?: PredictionVessel;
      /** A body of the system, whose place the system already gives. */
      body?: string;
    };

/** The target `vessel.target` names, or why the run cannot fly against it. */
export function targetAsked(
  target: VesselTarget | undefined,
  bodies: SystemBodies,
): TargetAsk {
  if (!target) return { none: true };
  if (target.kind === TargetKind.Body) {
    const body = bodies.bodies.find((b) => b.index === target.bodyIndex);
    return body?.name
      ? { id: String(target.bodyIndex), body: body.name }
      : { notKnown: reasons.targetBodyUnlisted };
  }
  if (target.kind !== TargetKind.Vessel && target.kind !== TargetKind.Part)
    return { notKnown: reasons.targetNoOrbit };
  const orbit = target.orbit;
  const about = bodies.bodies.find(
    (b) => b.index === orbit?.referenceBodyIndex,
  );
  const element = {
    sma: num(orbit?.sma),
    ecc: num(orbit?.ecc),
    inc: num(orbit?.inc),
    lan: num(orbit?.lan),
    argPe: num(orbit?.argPe),
    meanAnomalyAtEpoch: num(orbit?.meanAnomalyAtEpoch),
    epoch: num(orbit?.epoch),
  };
  if (
    !target.vesselId ||
    !about?.name ||
    !Object.values(element).every((v) => v !== undefined)
  )
    return { notKnown: reasons.targetOrbitUnread };
  return {
    id: target.vesselId,
    vessel: {
      name: target.vesselId,
      about: about.name,
      orbit: element as NonNullable<PredictionVessel["orbit"]>,
    },
  };
}

/**
 * What turns a placement on the run's axes into the game's scene axes: the
 * turn the game states at the reading, the altitude it states below which the
 * axes turn with the body, and how fast the body turns.
 */
export interface SceneAxes {
  /** The game's own non-rotating axes from the run's: the system's `toGame`. */
  toGame(s: { pos: Vec3; vel: Vec3 }): { pos: Vec3; vel: Vec3 };
  /** Radians, at `at`. */
  turn: number;
  /** The game time `turn` was stated at, as a UT. */
  at: number;
  /** Metres: the axes turn with the body below this height above the datum. */
  turnsBelow: number;
  /** Radians a second the body turns by. */
  bodyRate: number;
  /** The body the craft is about, whose radius the height is above. */
  radius: number;
  /** The game time the run starts at, as a UT. */
  base: number;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 | undefined => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : undefined;
};

/**
 * Where the target is relative to the craft at each sample, in the craft's
 * orbit frame: radial out from the body, along the track, and normal to the
 * orbit, and how fast it moves in those axes, which turn with the craft. A sample with no orbit plane (no motion about the body) has no
 * frame and is left out, never zero.
 */
export function targetColumnsOf(
  ask: Extract<TargetAsk, { id: string }>,
  system: SolarSystem,
  samples: readonly PredictedSample[],
  scene?: SceneAxes,
): TargetColumns {
  const out: TargetColumns = {
    id: ask.id,
    t: [],
    position: [],
    velocity: [],
    ...(scene ? { scenePosition: [], sceneVelocity: [] } : {}),
  };
  /* The scene axes change meaning across the height they turn with the body below, and nothing states how, so the scene figures end at the first sample on the other side of it from the reading; the orbit-frame figures are in the run's own axes and go on. */
  let sceneEnded = false;
  const startsBelow = scene
    ? (samples[0] ? length(samples[0].state.position) - scene.radius : 0) <
      scene.turnsBelow
    : false;
  if (scene && !startsBelow) out.sceneStill = true;
  for (const sample of samples) {
    if (scene && !sceneEnded) {
      const below =
        length(sample.state.position) - scene.radius < scene.turnsBelow;
      if (below !== startsBelow) {
        sceneEnded = true;
        out.endReason = reasons.sceneAxesChange(scene.turnsBelow);
      }
    }
    const own = { pos: sample.state.position, vel: sample.state.velocity };
    const there = ask.body
      ? system.transform(
          { pos: [0, 0, 0], vel: [0, 0, 0] },
          ask.body,
          sample.body,
          sample.t,
        )
      : ask.vessel
        ? (() => {
            const state = system.craftAbout(
              ask.vessel.about,
              sample.t,
              ask.vessel.name,
            );
            return state
              ? system.transform(state, ask.vessel.about, sample.body, sample.t)
              : undefined;
          })()
        : undefined;
    if (!there) continue;
    const radial = unit(own.pos);
    const normal = radial && unit(cross(own.pos, own.vel));
    const along = radial && normal && cross(normal, radial);
    if (!radial || !normal || !along) continue;
    const frame = (v: Vec3): [number, number, number] => [
      dot(v, radial),
      dot(v, along),
      dot(v, normal),
    ];
    /* The frame's axes turn with the craft about its orbit, so the rate is what is seen in them, as the contract says: two craft in one orbit at a fixed range read zero. */
    const turn = Math.hypot(...cross(own.pos, own.vel)) / dot(own.pos, own.pos);
    out.t.push(sample.t);
    out.position.push(
      frame([
        there.pos[0] - own.pos[0],
        there.pos[1] - own.pos[1],
        there.pos[2] - own.pos[2],
      ]),
    );
    const [vx, vy, vz] = frame([
      there.vel[0] - own.vel[0],
      there.vel[1] - own.vel[1],
      there.vel[2] - own.vel[2],
    ]);
    const [px, py] = out.position[out.position.length - 1];
    out.velocity.push([vx + turn * py, vy - turn * px, vz]);
    if (scene && !sceneEnded && out.scenePosition && out.sceneVelocity) {
      const relative = scene.toGame({
        pos: [
          there.pos[0] - own.pos[0],
          there.pos[1] - own.pos[1],
          there.pos[2] - own.pos[2],
        ],
        vel: [
          there.vel[0] - own.vel[0],
          there.vel[1] - own.vel[1],
          there.vel[2] - own.vel[2],
        ],
      });
      /* Below the height the axes turn with the body they are carried round with it; above it they stand where the reading found them. */
      const angle = startsBelow
        ? scene.turn + scene.bodyRate * (scene.base + sample.t - scene.at)
        : scene.turn;
      out.scenePosition.push(sceneOf(relative.pos, angle));
      out.sceneVelocity.push(sceneOf(relative.vel, angle));
    }
  }
  return out;
}

/** A vector in the game's non-rotating axes as it reads in the scene axes, laid out as `vessel.target` lays it out: the turn undone about the pole, then (x, z, y) back to the scene's own order. */
function sceneOf(v: Vec3, turn: number): [number, number, number] {
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const x = v[0] * c + v[1] * s;
  const y = -v[0] * s + v[1] * c;
  return [x, v[2], y];
}

const length = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
