import type { PredictedSample, Vec3 } from "@ksp-gonogo/prediction";
import type { RunInstant } from "@ksp-gonogo/sitrep-sdk/spine";

type Turn = (s: { pos: Vec3; vel: Vec3 }) => { pos: Vec3; vel: Vec3 };

/** What a sample does not hold of its own instant, which whoever flew the run does. */
export interface InstantContext {
  /** The game time of the sample. */
  ut: number;
  /** The index in `trackingStation.bodies` of the body the sample is about, where it has one. */
  bodyIndex?: number;
  /** Turns the run's axes onto the game's. With it, the instant carries the craft's place and its node on the game's axes. */
  toGame?: Turn;
  /** The craft's resources at the sample as `vessel.resources` carries them, where the caller states them. */
  resources?: RunInstant["resources"];
  actionGroups?: RunInstant["actionGroups"];
}

/** Degrees the run's axes are turned about the pole from the game's. */
export function lanTurn(toGame: Turn | undefined): number {
  const ahead = toGame?.({ pos: [1, 0, 0], vel: [0, 0, 0] }).pos;
  return ahead ? (Math.atan2(ahead[1], ahead[0]) * 180) / Math.PI : 0;
}

/**
 * One sample of a prediction run as the instant Topic fields are read from. The
 * live run and Planning both state a sample this way, so a field of a Topic is
 * the same figure of the sample in each.
 */
export function instantOfSample(
  s: PredictedSample,
  context: InstantContext,
  turn = lanTurn(context.toGame),
): RunInstant {
  /* A run flies on axes turned about the pole from the game's, so the angle of its node is turned onto the game's with its places. Nothing else of the elements depends on that turn. */
  const lan = context.toGame
    ? (((s.orbit.lan + turn) % 360) + 360) % 360
    : s.orbit.lan;
  const placed = context.toGame?.({
    pos: s.state.position,
    vel: s.state.velocity,
  });
  return {
    ut: context.ut,
    ...(context.bodyIndex === undefined
      ? {}
      : { referenceBodyIndex: context.bodyIndex }),
    ...s.flight,
    sma: s.orbit.sma,
    ecc: s.orbit.ecc,
    inc: s.orbit.inc,
    lan,
    argPe: s.orbit.argPe,
    meanAnomalyAtEpoch: s.orbit.meanAnomalyAtEpoch,
    mu: s.orbit.mu,
    timeToAp: s.orbit.timeToAp ?? null,
    timeToPe: s.orbit.timeToPe ?? null,
    ...(placed ? { position: placed.pos, velocity: placed.vel } : {}),
    ...s.propulsion,
    throttle: s.control.throttle,
    pitchInput: s.control.pitch,
    yawInput: s.control.yaw,
    rollInput: s.control.roll,
    ...(context.actionGroups ? { actionGroups: context.actionGroups } : {}),
    heading: s.attitude.heading,
    pitch: s.attitude.pitch,
    angleOfAttack: s.attitude.angleOfAttack,
    currentStage: s.structure.currentStage,
    partCount: s.structure.partCount,
    ...(context.resources ? { resources: context.resources } : {}),
    dvStages: s.dv.stages.map((stage) => ({ ...stage })),
    stageCount: s.dv.summary.stageCount,
    totalDvVac: s.dv.summary.totalDvVac,
    totalDvActual: s.dv.summary.totalDvActual,
    ...(s.thermal
      ? {
          maxSkinTempRatio: s.thermal.maxSkinTempRatio,
          maxInternalTempRatio: s.thermal.maxInternalTempRatio,
          ...(s.thermal.heatShieldTemp !== undefined
            ? {
                heatShieldTemp: s.thermal.heatShieldTemp,
                heatShieldFlux: s.thermal.heatShieldFlux,
              }
            : {}),
        }
      : {}),
  };
}
