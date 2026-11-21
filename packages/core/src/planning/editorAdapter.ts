import {
  type CraftPart,
  type DragCube,
  type PlanStep,
  type PredictionBody,
  type PredictionInput,
  type PredictionSystem,
  type Quat,
  rotate,
  type Six,
  type Vec3,
} from "@ksp-gonogo/prediction";
import {
  type EditorAtmosphere,
  type EditorCraft,
  type EditorDragCube,
  type EditorLaunch,
  type EditorPartPhysics,
  type EditorParts,
  type EditorPhysics,
  isValue,
  KspEditorFacility,
  type SystemBodies,
  type VesselPart,
} from "@ksp-gonogo/sitrep-sdk";

/** A figure off a reading, whether it arrived as a bare number or carrying its unit. */
export function num(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  return isValue(v) ? Number(v) : undefined;
}

const vec = (v: { x: unknown; y: unknown; z: unknown }): Vec3 => [
  num(v.x) ?? 0,
  num(v.y) ?? 0,
  num(v.z) ?? 0,
];

const six = (a: readonly unknown[]): Six => [
  num(a[0]) ?? 0,
  num(a[1]) ?? 0,
  num(a[2]) ?? 0,
  num(a[3]) ?? 0,
  num(a[4]) ?? 0,
  num(a[5]) ?? 0,
];
const cube = (c: EditorDragCube): DragCube => ({
  area: six(c.area),
  drag: six(c.drag),
  depth: six(c.depth),
});

/** The launch body's own figures, which the game lists with its bodies: metres, m³/s² and seconds per turn. */
export interface LaunchBodyFigures {
  radius: number;
  mu: number;
  rotationPeriod: number;
}

/**
 * The bodies of `trackingStation.bodies` as the flight model flies among
 * them, at the game time `ut`. A body without a name, radius or
 * gravitational parameter is left out, and so is one whose orbit lacks a
 * figure.
 */
export function systemOf(bodies: SystemBodies, ut: number): PredictionSystem {
  const named = new Map(bodies.bodies.map((b) => [b.index, b.name]));
  return {
    ut,
    bodies: bodies.bodies.flatMap((b) => {
      const radius = num(b.radius);
      const mu = num(b.gravParameter);
      if (!b.name || radius === undefined || mu === undefined) return [];
      const o = b.orbit;
      const elements = o && {
        sma: num(o.sma),
        ecc: num(o.ecc),
        inc: num(o.inc),
        lan: num(o.lan),
        argPe: num(o.argPe),
        meanAnomalyAtEpoch: num(o.meanAnomalyAtEpoch),
        epoch: num(o.epoch),
      };
      const orbit =
        elements && Object.values(elements).every((v) => v !== undefined)
          ? (elements as Required<{ [K in keyof typeof elements]: number }>)
          : undefined;
      const parent =
        b.parentIndex == null
          ? undefined
          : (named.get(b.parentIndex) ?? undefined);
      return [
        {
          name: b.name,
          index: b.index,
          radius,
          mu,
          ...(parent ? { parent } : {}),
          ...(num(b.sphereOfInfluence) !== undefined
            ? { soi: num(b.sphereOfInfluence) }
            : {}),
          ...(num(b.rotationPeriod)
            ? { rotationPeriod: num(b.rotationPeriod) }
            : {}),
          ...(num(b.initialRotation) !== undefined
            ? { initialRotation: num(b.initialRotation) }
            : {}),
          ...(orbit ? { orbit } : {}),
        },
      ];
    }),
  };
}

/** Why the editor's craft cannot be predicted, when it cannot. */
export type NoPrediction =
  /** The three editor Topics describe different edits, so the next sample is awaited. */
  | "revisions-differ"
  /** The craft is in the Spaceplane Hangar, and the model flies a craft from the pad only. */
  | "runway"
  /** A part on the craft has no flight-model figures. */
  | "part-missing"
  | "no-parts";

/**
 * The flight model's input from the editor's Topics, the launch body's
 * figures and the Flight Plan's steps, or the reason there is none. The three must be of one
 * revision: a part's id is only good within the revision it came with.
 */
export function predictionInput(
  craft: EditorCraft,
  parts: EditorParts,
  physics: EditorPhysics,
  launch: EditorLaunch,
  body: LaunchBodyFigures,
  steps: readonly PlanStep[],
): PredictionInput | NoPrediction {
  const revision = num(craft.revision);
  if (revision !== num(parts.revision) || revision !== num(physics.revision))
    return "revisions-differ";
  if (craft.facility === KspEditorFacility.SPH) return "runway";
  if (parts.parts.length === 0) return "no-parts";
  const out = craftParts(parts.parts, physics.parts);
  if (out === "part-missing") return out;

  return {
    craft: {
      name: craft.name,
      rootPartId: physics.rootPartId,
      parts: out,
      aerodynamics: physics.aerodynamics,
    },
    body: {
      name: launch.bodyName,
      radius: body.radius,
      mu: body.mu,
      rotationPeriod: body.rotationPeriod,
      atmosphere: launch.atmosphere
        ? atmosphereOf(launch.atmosphere)
        : undefined,
    },
    launch: {
      latitude: num(launch.latitude) ?? 0,
      longitude: num(launch.longitude) ?? 0,
      altitude: (num(launch.altitude) ?? 0) + standingHeight(out, physics),
    },
    plan: { steps },
  };
}

/** A body's air as the flight model reads it. */
export function atmosphereOf(
  air: EditorAtmosphere,
): NonNullable<PredictionBody["atmosphere"]> {
  return {
    depth: num(air.depth) ?? 0,
    molarMass: num(air.molarMass) ?? 0,
    adiabaticIndex: num(air.adiabaticIndex) ?? 0,
    table: {
      altitude: air.altitude.map((x) => num(x) ?? 0),
      pressure: air.pressure.map((x) => num(x) ?? 0),
      temperature: air.temperature.map((x) => num(x) ?? 0),
    },
  };
}

/**
 * The flight model's parts from the part rows of `editor.parts` or
 * `vessel.parts` and the figures for each on `editor.physics` or
 * `vessel.flightModel`, joined by id, or `"part-missing"` when a row has no
 * figures.
 */
export function craftParts(
  rows: readonly VesselPart[],
  physics: readonly EditorPartPhysics[],
): CraftPart[] | "part-missing" {
  const byId = new Map(physics.map((p) => [p.id, p]));
  const out: CraftPart[] = [];
  for (const row of rows) {
    const p = byId.get(row.id);
    if (!p) return "part-missing";
    const density = new Map(p.resources.map((r) => [r.name, num(r.density)]));
    const q = p.rotation.map((c) => num(c) ?? 0);
    const rotation: Quat = [q[0], q[1], q[2], q[3] ?? 1];
    /* A part with several engine modules is one engine with several modes, and the first is the mode it starts in. */
    const engine = p.engines[0];
    const wing = p.liftingSurface;
    const wheel = p.reactionWheel;
    const chute = p.parachute;
    out.push({
      id: row.id,
      parentId: row.parentId ?? null,
      name: row.name,
      title: row.title,
      position: vec(row.position),
      rotation,
      dryMass: num(row.dryMass) ?? 0,
      size: vec(row.bounds.size),
      centreOfMassOffset: vec(p.centreOfMassOffset),
      centreOfPressureOffset: vec(p.centreOfPressureOffset),
      centreOfLiftOffset: vec(p.centreOfLiftOffset),
      stage: num(row.inverseStage) ?? -1,
      resources: Object.entries(row.resources ?? {}).map(([name, r]) => ({
        name,
        amount: num(r.amount) ?? 0,
        maxAmount: num(r.maxAmount) ?? 0,
        density: density.get(name) ?? 0,
      })),
      crossfeed: p.crossfeed,
      dragCube: p.dragCube ? cube(p.dragCube) : undefined,
      angularDrag: num(p.angularDrag) ?? 0,
      bodyLiftMultiplier: num(p.bodyLiftMultiplier) ?? 1,
      stackAttachments: p.stackAttachments.map((a) => ({
        partId: a.partId,
        direction: vec(a.direction),
      })),
      engine: engine
        ? {
            maxThrust: num(engine.maxThrust) ?? 0,
            thrustLimiter: (num(engine.thrustPercentage) ?? 100) / 100,
            throttleLocked: engine.throttleLocked,
            isp: engine.ispCurve.map((k) => ({
              x: num(k.time) ?? 0,
              y: num(k.value) ?? 0,
              in: num(k.inTangent),
              out: num(k.outTangent),
            })),
            propellants: engine.propellants.map((x) => ({
              name: x.name,
              ratio: num(x.ratio) ?? 0,
            })),
            gimbalRange: num(engine.gimbalRange) ?? 0,
            thrustPosition: vec(engine.thrustPosition),
            thrustDirection: vec(engine.thrustDirection),
          }
        : undefined,
      liftingSurface: wing
        ? {
            liftCoefficient: num(wing.deflectionLiftCoeff) ?? 0,
            normal: vec(wing.normal),
            internalDrag: wing.useInternalDragModel,
            controlRange: num(wing.ctrlSurfaceRange),
          }
        : undefined,
      reactionWheel: wheel
        ? {
            pitch: num(wheel.pitchTorque) ?? 0,
            yaw: num(wheel.yawTorque) ?? 0,
            roll: num(wheel.rollTorque) ?? 0,
          }
        : undefined,
      decoupler: p.decoupler,
      launchClamp: p.launchClamp,
      parachute:
        chute?.semiDeployed && chute.deployed
          ? {
              minPressure: num(chute.minAirPressureToOpen) ?? 0,
              deployAltitude: num(chute.deployAltitude) ?? 0,
              semiDeployed: cube(chute.semiDeployed),
              deployed: cube(chute.deployed),
            }
          : undefined,
    });
  }
  return out;
}

/**
 * How far the craft's centre of mass stands above the pad: the launch site's
 * altitude is the pad's own, and the craft rests on its lowest part.
 */
function standingHeight(
  parts: readonly CraftPart[],
  physics: EditorPhysics,
): number {
  const root = parts.find((p) => p.id === physics.rootPartId) ?? parts[0];
  const up = rotate(root.rotation, [0, 1, 0]);
  const along = (v: Vec3) => v[0] * up[0] + v[1] * up[1] + v[2] * up[2];
  let lowest = Number.POSITIVE_INFINITY;
  let mass = 0;
  let moment = 0;
  for (const p of parts) {
    const axes: Vec3[] = [
      rotate(p.rotation, [1, 0, 0]),
      rotate(p.rotation, [0, 1, 0]),
      rotate(p.rotation, [0, 0, 1]),
    ];
    const half =
      (p.size[0] * Math.abs(along(axes[0])) +
        p.size[1] * Math.abs(along(axes[1])) +
        p.size[2] * Math.abs(along(axes[2]))) /
      2;
    lowest = Math.min(lowest, along(p.position) - half);
    const m =
      p.dryMass + p.resources.reduce((s, r) => s + r.amount * r.density, 0);
    mass += m;
    moment += along(p.position) * m;
  }
  return mass > 0 ? moment / mass - lowest : 0;
}

/**
 * How far the model's own sum of the parts is from the game's figures for the
 * craft: the mass as a fraction, and the centre of mass in metres. A craft a
 * mod weighs differently from its parts shows up here before it shows up as
 * a prediction that is quietly wrong.
 */
export function massDisagreement(
  craft: EditorCraft,
  input: PredictionInput,
): { mass: number; dryMass: number; centre: number | undefined } {
  let mass = 0;
  let dry = 0;
  let moment: Vec3 = [0, 0, 0];
  for (const p of input.craft.parts) {
    const m =
      p.dryMass + p.resources.reduce((s, r) => s + r.amount * r.density, 0);
    const at = p.position;
    mass += m;
    dry += p.dryMass;
    moment = [
      moment[0] + at[0] * m,
      moment[1] + at[1] * m,
      moment[2] + at[2] * m,
    ];
  }
  const game = num(craft.mass) ?? 0;
  const gameDry = num(craft.dryMass) ?? 0;
  const c = craft.centreOfMass ? vec(craft.centreOfMass) : undefined;
  return {
    mass: game > 0 ? Math.abs(mass - game) / game : 0,
    dryMass: gameDry > 0 ? Math.abs(dry - gameDry) / gameDry : 0,
    centre:
      c && mass > 0
        ? Math.hypot(
            moment[0] / mass - c[0],
            moment[1] / mass - c[1],
            moment[2] / mass - c[2],
          )
        : undefined,
  };
}
