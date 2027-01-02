import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import type { LossEmit } from "./landingLossModel";

/*
 * A craft falling through Kerbin's air. The last reading heard has it 10 km up,
 * and the prediction flown from it has the craft on the ground 100 s later,
 * where the run ends.
 */
export const AIR_HEARD_AT = 5_000;
export const AIR_DOWN_AT = AIR_HEARD_AT + 100;
const KERBIN = { index: 1, radius: 600_000, mu: 3.5316e12 };
const FALL = 100;

const heightAt = (ut: number) =>
  FALL * Math.max(0, AIR_DOWN_AT - Math.max(ut, AIR_HEARD_AT));

const ELEMENTS = {
  referenceBodyIndex: KERBIN.index,
  sma: 307_867,
  ecc: 0.994,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 3.2,
  mu: KERBIN.mu,
};

export const AIR_RUN: LiveRun = {
  startUt: AIR_HEARD_AT,
  endUt: AIR_DOWN_AT,
  endReason: "the craft reaches the ground",
  gaps: [],
  events: [],
  outcome: {
    kind: "impact",
    ut: AIR_DOWN_AT,
    latitude: 0,
    longitude: 0,
    speed: FALL,
    bodyIndex: KERBIN.index,
  },
  stateAt: (ut) => ({
    ...ELEMENTS,
    altitudeAsl: heightAt(ut),
    orbitalSpeed: 270,
  }),
  figuresAt: (ut) => ({
    latitude: 0,
    longitude: 0,
    verticalSpeed: -FALL,
    surfaceSpeed: FALL,
    altitudeTerrain: heightAt(ut),
  }),
  spreadAt: () => undefined,
};

/** One whole reading of the fall, as it was at `ut` or `height` metres up, or of the craft standing on the ground. */
export function airReadingAt(
  ut: number,
  { landed = false, thrust = 0, parachute = false, height = heightAt(ut) } = {},
): LossEmit[] {
  const meta = { validAt: ut, quality: Quality.Loaded };
  const speed = landed ? 0 : FALL;
  const values: Record<string, unknown> = {
    "trackingStation.bodies": {
      bodies: [
        {
          name: "Kerbin",
          index: KERBIN.index,
          parentIndex: 0,
          radius: KERBIN.radius,
          hasAtmosphere: true,
          maxAtmosphere: 70_000,
          atmosphere: { depth: 70_000 },
          orbit: null,
        },
      ],
    },
    "vessel.identity": {
      vesselId: "capsule",
      name: "Capsule",
      vesselType: 0,
      situation: landed ? Situation.Landed : Situation.Flying,
      parentBodyIndex: KERBIN.index,
      launchUt: null,
    },
    "vessel.orbit": { ...ELEMENTS, epoch: ut },
    "vessel.flight": {
      latitude: 0,
      longitude: 0,
      altitudeAsl: height,
      altitudeTerrain: height,
      verticalSpeed: -speed,
      surfaceSpeed: speed,
      orbitalSpeed: 270,
      atmDensity: 0.6,
    },
    "vessel.surface": {
      biome: "Shores",
      landedAt: landed ? "Shores" : null,
      heightFromTerrain: height,
    },
    "vessel.propulsion": {
      availableThrust: thrust,
      currentThrust: 0,
      totalMass: 1.6,
      dryMass: 1.6,
    },
    "comms.delay": { source: 0, oneWaySeconds: 0 },
    "vessel.landing": {
      outcome: "atmosphere-modelled",
      sampleSource: "predicted",
      terminalVelocity: FALL,
      atmosphericTimeToImpact: 100,
      projectedTouchdownSpeed: FALL,
      touchdownLimit: 7,
      ...(parachute && {
        parachuteState: "deployed",
        parachuteDeployment: "deployed",
      }),
    },
  };
  return Object.entries(values).map(([channel, value]) => ({
    channel,
    value,
    meta,
  }));
}
