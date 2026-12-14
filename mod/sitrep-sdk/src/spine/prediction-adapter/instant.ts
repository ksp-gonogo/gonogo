import { CommsDelaySource, type Situation } from "../../__generated__/contract";
import type { LiveRun } from "../live-run";

type Triple = readonly [number, number, number];

/** One resource's total on the craft at an instant of a run, as `vessel.resources` carries it. */
export interface InstantResource {
  current: number;
  max: number;
  active: true;
  displayName?: string;
}

/**
 * One instant of a prediction run, as the figures Topic fields are read from.
 * Each member is a column of the run: absent where the run that made the
 * instant does not carry it. The live run and Planning both state an instant
 * this way, and {@link PREDICTION_FIELDS} names the column behind each Topic
 * field.
 */
export interface RunInstant {
  /** The game time the instant is at. */
  ut: number;
  /** The index in `trackingStation.bodies` of the body the craft is about. */
  referenceBodyIndex?: number;
  /** Where the craft is in relation to that body: on the pad, in the air, on a suborbital path, in orbit or leaving it. */
  situation?: Situation;
  /** Every part still on the craft, as `vessel.parts` carries it, with the amounts and flows the run has them at. A part a stage dropped is not listed. */
  parts?: readonly Readonly<Record<string, unknown>>[];
  latitude?: number;
  longitude?: number;
  altitudeAsl?: number;
  altitudeTerrain?: number;
  verticalSpeed?: number;
  surfaceSpeed?: number;
  orbitalSpeed?: number;
  gForce?: number;
  dynamicPressureKPa?: number;
  mach?: number;
  atmDensity?: number;
  atmosphericTemperature?: number;
  sma?: number;
  ecc?: number;
  inc?: number;
  /** Degrees, on the axes of whoever made the instant: the game's for a live run. */
  lan?: number;
  argPe?: number;
  meanAnomalyAtEpoch?: number;
  mu?: number;
  /** Seconds to the next apoapsis, or null on a path that has none ahead. */
  timeToAp?: number | null;
  timeToPe?: number | null;
  /** The craft's place about its body on the game's non-rotating axes, in metres. */
  position?: Triple;
  velocity?: Triple;
  totalMass?: number;
  dryMass?: number;
  currentThrust?: number;
  availableThrust?: number;
  massFlow?: number;
  throttle?: number;
  pitchInput?: number;
  yawInput?: number;
  rollInput?: number;
  actionGroups?: readonly { index: number; name: string; state: boolean }[];
  heading?: number;
  pitch?: number;
  /** Degrees, or null while the craft is not moving through the air. */
  angleOfAttack?: number | null;
  currentStage?: number;
  partCount?: number;
  resources?: Readonly<Record<string, InstantResource>>;
  /** One entry per stage still to burn, each holding the figures of a `dv.stages` entry by field name. */
  dvStages?: readonly Readonly<Record<string, unknown>>[];
  stageCount?: number;
  totalDvVac?: number;
  totalDvActual?: number;
  /** The highest of each part's skin temperature over its skin's limit. */
  maxSkinTempRatio?: number;
  /** The highest of each part's temperature over its limit. */
  maxInternalTempRatio?: number;
  /** The internal temperature of the heat shield whose insides are hottest, in kelvin. */
  heatShieldTemp?: number;
  /** The heat the hottest heat shield's ablator carries away, in kilowatts. */
  heatShieldFlux?: number;
  /** The target's place and velocity relative to the craft in the craft's orbit frame. */
  targetOrbitRelativePosition?: Triple;
  targetOrbitRelativeVelocity?: Triple;
  /** The same in the game's scene axes, where the run can state them. */
  targetRelativePosition?: Triple;
  targetRelativeVelocity?: Triple;
  /** Seconds one way along the route home, or null where no link home is open. */
  oneWaySeconds?: number | null;
  /** How the delay was worked out, as `comms.delay`'s `source` names it. */
  delaySource?: CommsDelaySource;
}

/** A column of a run: one member of {@link RunInstant}. */
export type RunColumn = keyof RunInstant;

/**
 * Resource totals as `vessel.resources` carries them, where every resource on
 * the craft counts as in use. A resource not known at `t` is left out, since
 * no figure for it is a figure the run knows.
 */
export function instantResources(
  totals: Readonly<Record<string, { current: number; max: number }>>,
  unknownFrom: ReadonlyMap<string, number>,
  t: number,
  names: Readonly<Record<string, string>> = {},
): Record<string, InstantResource> {
  const out: Record<string, InstantResource> = {};
  for (const [name, held] of Object.entries(totals)) {
    if ((unknownFrom.get(name) ?? Number.POSITIVE_INFINITY) <= t) continue;
    out[name] = {
      ...held,
      active: true,
      ...(names[name] === undefined ? {} : { displayName: names[name] }),
    };
  }
  return out;
}

/** The instant of the live run at `ut`, or `undefined` where the run does not cover it. */
export function instantOfLiveRun(
  run: LiveRun,
  ut: number,
): RunInstant | undefined {
  const state = run.stateAt(ut);
  if (!state) return undefined;
  const target = run.targetAt?.(ut);
  const delay = run.delayAt?.(ut);
  const { resources, ...figures } = run.figuresAt?.(ut) ?? {};
  return {
    ...figures,
    ...(resources
      ? { resources: instantResources(resources, new Map(), ut) }
      : {}),
    ut,
    ...(state.referenceBodyIndex >= 0
      ? { referenceBodyIndex: state.referenceBodyIndex }
      : {}),
    altitudeAsl: state.altitudeAsl,
    orbitalSpeed: state.orbitalSpeed,
    sma: state.sma,
    ecc: state.ecc,
    inc: state.inc,
    lan: state.lan,
    argPe: state.argPe,
    meanAnomalyAtEpoch: state.meanAnomalyAtEpoch,
    mu: state.mu,
    ...(state.position && state.velocity
      ? { position: state.position, velocity: state.velocity }
      : {}),
    ...(target
      ? {
          targetOrbitRelativePosition: target.orbitRelativePosition,
          targetOrbitRelativeVelocity: target.orbitRelativeVelocity,
          ...(target.relativePosition && target.relativeVelocity
            ? {
                targetRelativePosition: target.relativePosition,
                targetRelativeVelocity: target.relativeVelocity,
              }
            : {}),
        }
      : {}),
    ...(delay && "noRoute" in delay
      ? { oneWaySeconds: null, delaySource: CommsDelaySource.None }
      : delay && "oneWaySeconds" in delay
        ? {
            oneWaySeconds: delay.oneWaySeconds,
            delaySource: CommsDelaySource.SignalDelay,
          }
        : {}),
  };
}
