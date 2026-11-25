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
import type { LiveRunTarget } from "@ksp-gonogo/sitrep-sdk/spine";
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

/** The target's place relative to the craft at each sample, in the craft's orbit frame and, where stated, the game's scene axes, one array per figure. */
export interface TargetColumns {
  id: string;
  t: number[];
  position: [number, number, number][];
  velocity: [number, number, number][];
  /** The same, in the scene axes as `vessel.target` lays them out. Absent where the run cannot state them. */
  scenePosition?: [number, number, number][];
  sceneVelocity?: [number, number, number][];
  /* The scene arrays are a prefix of the samples: they stop at the first sample on the far side of the height the scene axes change meaning across. */
  /** True when the scene axes stand still over the run, because the craft is above the height they turn with the body below. */
  sceneStill?: true;
  /** Why the scene figures stop before the run does, when they do. */
  endReason?: string;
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

/** The target's place `t` seconds into the run, drawn straight between the samples either side of it. */
export function targetAtColumns(
  c: TargetColumns,
  t: number,
): LiveRunTarget | undefined {
  if (c.t.length === 0 || t < c.t[0] || t > c.t[c.t.length - 1])
    return undefined;
  let lo = 0;
  let hi = c.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const j = Math.min(lo + 1, c.t.length - 1);
  const along = j > lo ? (t - c.t[lo]) / (c.t[j] - c.t[lo]) : 0;
  const between = (a: [number, number, number], b: [number, number, number]) =>
    [
      a[0] + along * (b[0] - a[0]),
      a[1] + along * (b[1] - a[1]),
      a[2] + along * (b[2] - a[2]),
    ] as const;
  return {
    id: c.id,
    orbitRelativePosition: between(c.position[lo], c.position[j]),
    orbitRelativeVelocity: between(c.velocity[lo], c.velocity[j]),
    ...(c.scenePosition && c.sceneVelocity && j < c.scenePosition.length
      ? {
          relativePosition: between(c.scenePosition[lo], c.scenePosition[j]),
          relativeVelocity: between(c.sceneVelocity[lo], c.sceneVelocity[j]),
          ...(c.sceneStill ? { sceneStill: true as const } : {}),
        }
      : {}),
  };
}
