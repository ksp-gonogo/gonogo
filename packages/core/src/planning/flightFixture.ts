import {
  askBodyTable,
  CraftPath,
  encounterThrough,
  flightState,
  planMoonTransferOn,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  ManeuverFrame,
  PropagationHorizonKind,
  Situation,
  type SystemBodies,
  TrajectoryKind,
  VesselType,
  type WireOf,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { systemOf } from "./editorAdapter";

/** The radius of the fixture craft's circular orbit of Kerbin, in metres. */
const ORBIT_RADIUS = 700_000;
/** The decoupler that dropped the lower stage of the two-stage craft. */
const DECOUPLER_NAME = "Decoupler.1";
/** The periapsis at the Mun the node's transfer aims for, in metres above its datum. */
const ARRIVAL = 20_000;

/** The fixture craft's circular orbit of the body at `referenceBodyIndex`, as the mod sends it. */
const CIRCULAR_ORBIT = (
  referenceBodyIndex: number,
  ut: number,
  mu: number,
  sma = ORBIT_RADIUS,
) => ({
  referenceBodyIndex,
  sma,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: ut,
  mu,
  timeToAp: null,
  timeToPe: null,
  encounter: null,
  patches: [],
  horizon: {
    kind: PropagationHorizonKind.Unbounded,
    trajectoryKind: TrajectoryKind.Analytic,
  },
  meta: { source: "vessel:fixture", quality: 0 },
});

/** A manoeuvre node as the mod sends it, with its prograde Δv in m/s. */
export type FixtureNode = Readonly<Record<string, unknown>> & {
  dvPrograde: number;
};

/** The flight Topics of a craft already flying, as the mod sends them. */
export interface FlightWire {
  "vessel.orbit": Readonly<Record<string, unknown>>;
  "vessel.parts": unknown;
  "vessel.flightModel": unknown;
  "vessel.structure": unknown;
  "vessel.identity": unknown;
  "vessel.maneuver": {
    nodes: readonly FixtureNode[];
    planner: string;
    meta: { source: string };
  };
  "vessel.flight": unknown;
}

/** The burn of a transfer to the Mun from the fixture craft's orbit: when it starts, in seconds from `ut`, and its Δv, in m/s. */
export interface TransferNode {
  at: number;
  dv: number;
}

/**
 * The transfer node a game would plan for the fixture craft, found from the
 * stand-in provider's paths and body places. `null` where the bodies have no
 * Kerbin and Mun to plan between or no transfer is found.
 */
export async function transferNodeFor(
  bodies: WireOf<SystemBodies>,
  ut: number,
): Promise<TransferNode | null> {
  const system = systemOf(
    wrapTopicPayload<SystemBodies>("trackingStation.bodies", bodies),
    ut,
  );
  const home = system.bodies.find((b) => b.name === "Kerbin");
  const moon = system.bodies.find((b) => b.name === "Mun");
  const moonOrbit = moon?.orbit;
  const moonSoi = moon?.soi;
  if (!home || !moon || !moonOrbit || !moonSoi || moon.index === undefined)
    return null;
  const mu = home.mu;
  const craftPeriod = 2 * Math.PI * Math.sqrt(ORBIT_RADIUS ** 3 / mu);
  const moonPeriod = 2 * Math.PI * Math.sqrt(moonOrbit.sma ** 3 / mu);
  const lead = 600;
  const craft = { index: home.index ?? 1, mu };
  const moonAt = await askBodyTable(
    keplerSource,
    {
      bodyIndex: moon.index,
      centreBodyIndex: craft.index,
      from: ut + lead,
      to: ut + lead + 2.5 * moonPeriod + 3 * craftPeriod,
      period: moonPeriod,
    },
    { orbit: moonOrbit, parentMu: mu },
  );
  /* The fixture orbit's mean anomaly is zero with its node and periapsis on the reference direction, so the craft starts on the +X axis moving along +Y. */
  const path = new CraftPath(keplerSource, craft, {
    ut,
    position: [ORBIT_RADIUS, 0, 0],
    velocity: [0, Math.sqrt(mu / ORBIT_RADIUS), 0],
  });
  const found = await planMoonTransferOn(
    {
      mu,
      craftPeriod,
      nowUt: ut,
      leadSeconds: lead,
      periapsisAltitude: ARRIVAL,
      moon: {
        mu: moon.mu,
        radius: moon.radius,
        soi: moonSoi,
        period: moonPeriod,
        state: moonAt,
      },
    },
    (span) => path.over(span),
    encounterThrough(keplerSource, craft),
  );
  return found && { at: found.burnUt - ut, dv: found.deltaV };
}

/**
 * The upper stage of the two-stage craft a real game sent from the editor,
 * as it would fly in a circular orbit at `ut`, 100 km above Kerbin unless
 * `body` and `altitude` place it elsewhere, its lower
 * stage dropped and its engine lit by the stage that dropped it, with a
 * manoeuvre node for a transfer to the Mun when `node` is one, as
 * {@link transferNodeFor} finds it.
 * Not a flight a game flew: the parts and the bodies are the game's, the
 * orbit and the node are placed here.
 */
export function flightWire(
  editor: {
    parts: WireOf<EditorParts>;
    physics: WireOf<EditorPhysics>;
    launch: WireOf<EditorLaunch>;
  },
  bodies: WireOf<SystemBodies>,
  ut: number,
  {
    node = false,
    body: about = "Kerbin",
    altitude,
  }: {
    node?: TransferNode | false;
    /** The body the orbit is about, by name. Absent is Kerbin. */
    body?: string;
    /** The orbit's height above the body's datum, in metres. Absent is 100 km about Kerbin. */
    altitude?: number;
  } = {},
): FlightWire {
  const decoupler = editor.parts.parts.find((p) => p.name === DECOUPLER_NAME);
  const dropped = new Set<string>(decoupler ? [decoupler.id] : []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of editor.parts.parts)
      if (p.parentId && dropped.has(p.parentId) && !dropped.has(p.id)) {
        dropped.add(p.id);
        grew = true;
      }
  }
  /* An engine that has burned holds no propellant of its own; the tank above it is full. */
  const parts = editor.parts.parts.filter((p) => !dropped.has(p.id));
  const physics = editor.physics.parts.filter((p) => !dropped.has(p.id));

  const kerbin = bodies.bodies.find((b) => b.name === about);
  const mu = Number(kerbin?.gravParameter ?? 0);
  const radius =
    altitude === undefined
      ? ORBIT_RADIUS
      : Number(kerbin?.radius ?? 0) + altitude;
  const orbit = CIRCULAR_ORBIT(kerbin?.index ?? 1, ut, mu, radius);

  const system = systemOf(
    wrapTopicPayload<SystemBodies>("trackingStation.bodies", bodies),
    ut,
  );
  const home = system.bodies.find((b) => b.name === about);
  const nodes: FixtureNode[] = [];
  const start = home ? flightState({ ...orbit, mu }, home, ut) : undefined;
  if (node) {
    const plan = node;
    nodes.push({
      id: "fixture-node-1",
      ut: ut + plan.at,
      ignitionUt: null,
      cutoffUt: null,
      frame: ManeuverFrame.RadialNormalPrograde,
      dvRadial: 0,
      dvNormal: 0,
      dvPrograde: plan.dv,
      dvTotal: plan.dv,
      patches: [],
    });
  }
  const speed = Math.sqrt(mu / radius);
  return {
    "vessel.orbit": orbit,
    "vessel.parts": { parts, meta: { source: "vessel:fixture" } },
    "vessel.flightModel": {
      rootPartId: editor.physics.rootPartId,
      aerodynamics: "stock",
      parts: physics,
      bodyName: about,
      atmosphere: editor.launch.atmosphere ?? null,
      meta: { source: "vessel:fixture" },
    },
    "vessel.structure": {
      currentStage: 0,
      partCount: parts.length,
      meta: { source: "vessel:fixture" },
    },
    "vessel.identity": {
      vesselId: "fixture",
      name: "Two Stage",
      vesselType: VesselType.Ship,
      situation: Situation.Orbiting,
      parentBodyIndex: kerbin?.index ?? 1,
      launchUt: ut - 1_800,
      meta: { source: "vessel:fixture" },
    },
    "vessel.maneuver": {
      nodes,
      planner: "stock",
      meta: { source: "vessel:fixture" },
    },
    "vessel.flight": {
      latitude: 0,
      longitude: start
        ? (Math.atan2(start.position[1], start.position[0]) * 180) / Math.PI
        : 0,
      altitudeAsl: radius - Number(kerbin?.radius ?? 600_000),
      orbitalSpeed: speed,
    },
  };
}
