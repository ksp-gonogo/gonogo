import {
  flightState,
  type PlanStep,
  type PredictionInput,
} from "@ksp-gonogo/prediction";
import {
  ManeuverFrame,
  type ManeuverNode,
  type SystemBodies,
  unlessLocked,
  type VesselFlightModel,
  type VesselManeuver,
  type VesselOrbit,
  type VesselParts,
} from "@ksp-gonogo/sitrep-sdk";
import { atmosphereOf, craftParts, num, systemOf } from "./editorAdapter";

/** What the flight model is given of a craft already flying, as the game last reported it. */
export interface FlightReadings {
  orbit: VesselOrbit;
  parts: VesselParts;
  model: VesselFlightModel;
  /** The stage the craft is on, from `vessel.structure`. */
  stage: number;
  bodies: SystemBodies;
  maneuver?: VesselManeuver;
}

/** Why a flying craft cannot be predicted, when it cannot. */
export type NoFlightPrediction =
  /** `vessel.parts` and `vessel.flightModel` list different parts, around a staging or a docking, so the next reading is awaited. */
  | "part-missing"
  /** The body the craft is about is not among the bodies the game listed, or lacks a figure. */
  | "no-body"
  | "no-parts";

/** The id of the plan's burn for the node at `index` of `vessel.maneuver`, by the node's own id when it carries one. */
export const burnId = (nodeId: string, index: number): string =>
  `node:${nodeId || index}`;

/**
 * The craft's manoeuvre nodes still ahead of `ut` as burns of the plan, in
 * the order the game flies them. A node whose Δv is in a basis this model
 * does not know, or carries a figure the game could not give, is left out,
 * and so are the nodes the game holds no plan for.
 */
export function nodeBurns(
  maneuver: VesselManeuver | undefined,
  ut: number,
): PlanStep[] {
  const nodes = maneuver ? unlessLocked(maneuver.nodes) : undefined;
  return (nodes ?? []).flatMap((node: ManeuverNode, i) => {
    const at = num(node.ut);
    const prograde = num(node.dvPrograde);
    const normal = num(node.dvNormal);
    const radial = num(node.dvRadial);
    if (
      at === undefined ||
      at < ut ||
      node.frame !== ManeuverFrame.RadialNormalPrograde ||
      prograde === undefined ||
      normal === undefined ||
      radial === undefined
    )
      return [];
    return [
      {
        id: burnId(node.id, i),
        kind: "burn",
        inputs: { at: at - ut, prograde, normal, radial },
      },
    ];
  });
}

/**
 * The flight model's input for a craft already flying, from `ut`, the game
 * time its orbit was read at: its parts as they are, the stage it is on, the
 * body it is about with that body's air, and a plan of its manoeuvre nodes
 * followed by `steps`, the Flight Plan's. Or the reason there is none.
 */
export function flightPredictionInput(
  readings: FlightReadings,
  ut: number,
  steps: readonly PlanStep[],
): { input: PredictionInput; burns: PlanStep[] } | NoFlightPrediction {
  const { orbit, parts, model, bodies } = readings;
  if (parts.parts.length === 0) return "no-parts";
  const craft = craftParts(parts.parts, model.parts);
  if (craft === "part-missing") return craft;

  const system = systemOf(bodies, ut);
  const about = bodies.bodies.find((b) => b.index === orbit.referenceBodyIndex);
  const body = system.bodies.find((b) => b.name === about?.name);
  const elements = {
    sma: num(orbit.sma),
    ecc: num(orbit.ecc),
    inc: num(orbit.inc),
    lan: num(orbit.lan),
    argPe: num(orbit.argPe),
    meanAnomalyAtEpoch: num(orbit.meanAnomalyAtEpoch),
    epoch: num(orbit.epoch),
    mu: num(orbit.mu),
  };
  if (
    !body ||
    !body.rotationPeriod ||
    !Object.values(elements).every((v) => v !== undefined)
  )
    return "no-body";
  const start = flightState(
    elements as { [K in keyof typeof elements]: number },
    body,
    ut,
  );
  const burns = nodeBurns(readings.maneuver, ut);
  return {
    burns,
    input: {
      craft: {
        name: "",
        rootPartId: model.rootPartId,
        parts: craft,
        aerodynamics: model.aerodynamics,
      },
      body: {
        name: body.name,
        radius: body.radius,
        mu: body.mu,
        rotationPeriod: body.rotationPeriod,
        atmosphere:
          model.atmosphere && model.bodyName === body.name
            ? atmosphereOf(model.atmosphere)
            : undefined,
      },
      launch: { latitude: 0, longitude: 0, altitude: 0 },
      plan: { steps: [...burns, ...steps] },
      system,
      start: { ...start, stage: readings.stage },
    },
  };
}
