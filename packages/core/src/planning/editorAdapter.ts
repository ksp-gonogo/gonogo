import {
  type CraftPart,
  type DragCube,
  inSpaceStageDv,
  type PartCanopy,
  type PartEngine,
  type PartGimbal,
  type PartSolid,
  type PlanStep,
  type PredictionBody,
  type PredictionInput,
  type PredictionSystem,
  type PredictionVessel,
  type Quat,
  type RollGeometry,
  rollGeometry,
  rotate,
  type Six,
  type Vec3,
} from "@ksp-gonogo/prediction";
import {
  type EditorAtmosphere,
  type EditorCanopy,
  type EditorCraft,
  type EditorCurveKey,
  type EditorDragCube,
  type EditorEngine,
  type EditorLaunch,
  type EditorPartPhysics,
  type EditorParts,
  type EditorPhysics,
  isValue,
  KspEditorFacility,
  type PartShapeMesh,
  Situation,
  type SystemBodies,
  type TrackingStationCatalog,
  type VesselPart,
} from "@ksp-gonogo/sitrep-sdk";
import type { ContactRelay } from "./commsContacts";

type CatalogEntry = TrackingStationCatalog["entries"][number];

/* A craft on the ground or the water has no orbit: the game gives it one with no size, which no solver can place it by. */
const RESTING = new Set<Situation>([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/**
 * Where a craft resting on its body is, from the catalog: its latitude and
 * longitude, and its height above the body's radius where it is known. A
 * craft on the water floats at the sea's height, the body's radius. The
 * catalog gives no height for a craft on the ground.
 */
function surfaceOf(entry: CatalogEntry): NonNullable<ContactRelay["surface"]> {
  const latitude = num(entry.latitude);
  const longitude = num(entry.longitude);
  if (latitude === undefined || longitude === undefined) return {};
  return {
    latitude,
    longitude,
    ...(entry.situation === Situation.Splashed ? { altitude: 0 } : {}),
  };
}

/** A figure off a reading, whether it arrived as a bare number or carrying its unit. */
export function num(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  return isValue(v) ? Number(v) : undefined;
}

/** The editor states a reaction wheel's torque in newton metres, and the prediction counts it in kilonewton metres. */
const NEWTON_METRES_PER_KILONEWTON_METRE = 1000;

const vec = (v: { x: unknown; y: unknown; z: unknown }): Vec3 => [
  num(v.x) ?? 0,
  num(v.y) ?? 0,
  num(v.z) ?? 0,
];

/* The top of the 16-bit range a packed point's coordinate runs over, from the low corner of its box to the high. */
const PACKED_MAX = 65535;

function uint16s(base64: string): number[] {
  const text = atob(base64);
  const out: number[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push(text.charCodeAt(i) | (text.charCodeAt(i + 1) << 8));
  return out;
}

/** A part's solids off its packed colliders, leaving out one whose faces name a point it does not have. */
export function partSolids(
  colliders: readonly {
    min: { x: unknown; y: unknown; z: unknown };
    max: { x: unknown; y: unknown; z: unknown };
    positions: string;
    indices: string;
  }[],
): PartSolid[] {
  const out: PartSolid[] = [];
  for (const c of colliders) {
    const low = vec(c.min);
    const high = vec(c.max);
    const points = uint16s(c.positions).map(
      (q, i) => low[i % 3] + (q / PACKED_MAX) * (high[i % 3] - low[i % 3]),
    );
    const triangles = uint16s(c.indices);
    if (triangles.some((index) => index * 3 + 2 >= points.length)) continue;
    out.push({ points, triangles });
  }
  return out;
}

const six = (a: readonly unknown[]): Six => [
  num(a[0]) ?? 0,
  num(a[1]) ?? 0,
  num(a[2]) ?? 0,
  num(a[3]) ?? 0,
  num(a[4]) ?? 0,
  num(a[5]) ?? 0,
];
const curveKeys = (keys: readonly EditorCurveKey[]) =>
  keys.map((k) => ({
    x: num(k.time) ?? 0,
    y: num(k.value) ?? 0,
    in: num(k.inTangent),
    out: num(k.outTangent),
  }));

const cube = (c: EditorDragCube): DragCube => ({
  area: six(c.area),
  drag: six(c.drag),
  depth: six(c.depth),
  ...(c.center && c.size
    ? { center: triple(c.center), size: triple(c.size) }
    : {}),
});

const triple = (a: readonly unknown[]): Vec3 => [
  num(a[0]) ?? 0,
  num(a[1]) ?? 0,
  num(a[2]) ?? 0,
];

type BodyThermalFigures = NonNullable<
  PredictionSystem["bodies"][number]["thermal"]
>;

/**
 * A body's heat figures as the flight model reads them, or `undefined` when
 * the stream sent none or a figure the model needs is missing.
 */
function bodyThermalOf(
  b: SystemBodies["bodies"][number],
): BodyThermalFigures | undefined {
  const t = b.thermal;
  const radius = num(b.radius);
  const rotationPeriod = num(b.rotationPeriod);
  if (!t || radius === undefined || rotationPeriod === undefined)
    return undefined;
  const sea = num(t.seaLevelTemperature);
  const keys = (
    list: readonly {
      inSlope: unknown;
      outSlope: unknown;
    }[],
    at: (k: never) => unknown,
    value: (k: never) => unknown,
  ) =>
    list.map((k) => ({
      at: num(at(k as never)) ?? 0,
      value: num(value(k as never)) ?? 0,
      inSlope: num(k.inSlope) ?? 0,
      outSlope: num(k.outSlope) ?? 0,
    }));
  const byAngle = (k: { angleDegrees: unknown }) => k.angleDegrees;
  return {
    radius,
    emissivity: num(t.emissivity) ?? 0,
    albedo: num(t.albedo) ?? 0,
    solarDayLength: num(t.solarDayLength) ?? 0,
    coreTemperatureOffset: num(t.coreTemperatureOffset) ?? 0,
    rotationPeriod,
    inclination: num(b.orbit?.inc) ?? 0,
    ...(sea !== undefined
      ? {
          air: {
            seaLevelTemperature: sea,
            latitudeTemperatureBias: keys(
              t.latitudeTemperatureBias,
              byAngle,
              (k: { temperature: unknown }) => k.temperature,
            ),
            latitudeTemperatureSunMult: keys(
              t.latitudeTemperatureSunMult,
              byAngle,
              (k: { temperature: unknown }) => k.temperature,
            ),
            axialTemperatureSunBias: keys(
              t.axialTemperatureSunBias,
              byAngle,
              (k: { temperature: unknown }) => k.temperature,
            ),
            axialTemperatureSunMult: keys(
              t.axialTemperatureSunMult,
              byAngle,
              (k: { ratio: unknown }) => k.ratio,
            ),
            eccentricityTemperatureBias: keys(
              t.eccentricityTemperatureBias,
              (k: { share: unknown }) => k.share,
              (k: { temperature: unknown }) => k.temperature,
            ),
          },
        }
      : {}),
  };
}

/** The launch body's own figures, which the game lists with its bodies: metres, m³/s² and seconds per turn. */
export interface LaunchBodyFigures {
  radius: number;
  mu: number;
  rotationPeriod: number;
  /** True when the body's air holds oxygen, from `trackingStation.bodies`. */
  hasOxygen?: boolean;
}

type Elements = NonNullable<PredictionVessel["orbit"]>;

/* An orbit off a reading as the flight model takes it, or `undefined` when any figure is missing. */
function orbitOf(
  o: { [K in keyof Elements]?: unknown } | null | undefined,
): Elements | undefined {
  if (!o) return undefined;
  const elements = {
    sma: num(o.sma),
    ecc: num(o.ecc),
    inc: num(o.inc),
    lan: num(o.lan),
    argPe: num(o.argPe),
    meanAnomalyAtEpoch: num(o.meanAnomalyAtEpoch),
    epoch: num(o.epoch),
  };
  return Object.values(elements).every((v) => v !== undefined)
    ? (elements as Elements)
    : undefined;
}

/**
 * The other craft the plan's "Pick target" steps name, from
 * `trackingStation.catalog`, each with the body it is about and its orbit. A
 * name that is a body's is left to the bodies. A craft whose orbit lacks a
 * figure, one landed, splashed or on the pad, or one whose body is not listed
 * is left out; of several craft with one name, the first listed is taken.
 */
export function targetVesselsOf(
  catalog: TrackingStationCatalog | undefined,
  bodies: SystemBodies | undefined,
  steps: readonly PlanStep[] | undefined,
): PredictionVessel[] {
  if (!catalog || !bodies) return [];
  const bodyNames = new Map(bodies.bodies.map((b) => [b.index, b.name]));
  const named = new Set(
    (steps ?? []).flatMap((s) =>
      s.kind === "target" && typeof s.inputs.target === "string"
        ? [s.inputs.target]
        : [],
    ),
  );
  for (const b of bodies.bodies) if (b.name) named.delete(b.name);
  return [...named].flatMap((name) => {
    const entry = catalog.entries.find((e) => e.name === name);
    const about =
      entry?.bodyIndex == null ? undefined : bodyNames.get(entry.bodyIndex);
    const orbit =
      entry && !RESTING.has(entry.situation) ? orbitOf(entry.orbit) : undefined;
    return entry && about && orbit ? [{ name, about, orbit }] : [];
  });
}

/**
 * The other craft a comms model can pass the signal through, from the ids the
 * model lists and `trackingStation.catalog`: each as the provider is asked
 * where it will be, under its id, and as the contact sweep reads it. A craft
 * landed, splashed or on the pad rests where the catalog places it on its body
 * and is not asked of the provider. A craft the catalog does not hold, whose
 * orbit lacks a figure or whose body is not listed is left out, since it
 * cannot be placed.
 */
export function relayCraftOf(
  catalog: TrackingStationCatalog | undefined,
  bodies: SystemBodies | undefined,
  relayIds: readonly string[] | undefined,
): {
  vessels: PredictionVessel[];
  relays: ContactRelay[];
} {
  const vessels: PredictionVessel[] = [];
  const relays: ContactRelay[] = [];
  if (!catalog || !bodies) return { vessels, relays };
  const bodyNames = new Map(bodies.bodies.map((b) => [b.index, b.name]));
  for (const id of new Set(relayIds ?? [])) {
    const entry = catalog.entries.find((e) => `vessel:${e.vesselId}` === id);
    const about =
      entry?.bodyIndex == null ? undefined : bodyNames.get(entry.bodyIndex);
    if (!entry || !about) continue;
    if (RESTING.has(entry.situation)) {
      relays.push({ id, name: entry.name, about, surface: surfaceOf(entry) });
      continue;
    }
    const orbit = orbitOf(entry.orbit);
    if (!orbit) continue;
    vessels.push({ name: id, about, orbit });
    relays.push({ id, name: entry.name, about });
  }
  return { vessels, relays };
}

/**
 * The bodies of `trackingStation.bodies` as the flight model flies among
 * them, at the game time `ut`. A body without a name, radius or
 * gravitational parameter is left out, and so is one whose orbit lacks a
 * figure. A body the stream sends no air for is one whose air is not known.
 */
export function systemOf(bodies: SystemBodies, ut: number): PredictionSystem {
  const named = new Map(bodies.bodies.map((b) => [b.index, b.name]));
  const solarLuminosity = num(bodies.solarLuminosity);
  const spaceTemperature = num(bodies.spaceTemperature);
  return {
    ut,
    ...(solarLuminosity !== undefined ? { solarLuminosity } : {}),
    ...(spaceTemperature !== undefined ? { spaceTemperature } : {}),
    bodies: bodies.bodies.flatMap((b) => {
      const radius = num(b.radius);
      const mu = num(b.gravParameter);
      if (!b.name || radius === undefined || mu === undefined) return [];
      const elements = orbitOf(b.orbit);
      const own = num(b.orbit?.orbitGravParameter);
      const orbit =
        elements && own !== undefined ? { ...elements, mu: own } : elements;
      const thermal = bodyThermalOf(b);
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
          ...(thermal ? { thermal } : {}),
          ...(b.atmosphere === null
            ? { atmosphere: null }
            : b.atmosphere
              ? {
                  atmosphere:
                    num(b.atmosphere.depth) !== undefined
                      ? { depth: num(b.atmosphere.depth) }
                      : {},
                }
              : {}),
        },
      ];
    }),
  };
}

/** Why the editor's craft cannot be predicted, when it cannot. */
export type NoPrediction =
  /** The three editor Topics describe different edits, so the next sample is awaited. */
  | "revisions-differ"
  /** The craft is in the Spaceplane Hangar and the plan does not start with a take-off. */
  | "no-take-off"
  /** The craft is in the Spaceplane Hangar and the launch site's runway is not one the model knows. */
  | "runway"
  /** The craft is in the Spaceplane Hangar and has no wheels down to roll on. */
  | "no-wheels"
  /** The craft's wheels are not a nose wheel ahead of the centre of mass and main wheels behind it. */
  | "gear-layout"
  /** A part on the craft has no flight-model figures. */
  | "part-missing"
  /** A parachute on the craft gave no figures to fly it by. */
  | "part-unread"
  /** The plan launches or takes off, and no part of the craft has an engine, so there is no thrust the model can fly it with. */
  | "no-thrust"
  | "no-parts"
  /** The game flies the craft with a mod's aerodynamics, a model is registered for it, and its data for this craft revision has not arrived. */
  | "aero-waiting"
  /** The game flies the craft with a mod's aerodynamics and no model is registered for it. */
  | "aero-no-model";

/** The vacuum Δv of each stage of the editor's craft with every engine in the mode it has in space, `undefined` where the game's own figures stand. */
export function padDvInSpace(
  parts: EditorParts,
  physics: EditorPhysics,
): { stage: number; dvVac: number }[] | undefined {
  const craft = craftParts(parts.parts, physics.parts, false);
  if (typeof craft === "string") return undefined;
  const stages = inSpaceStageDv(
    {
      name: "",
      rootPartId: physics.rootPartId,
      parts: craft,
      aerodynamics: physics.aerodynamics,
    },
    Math.max(0, ...craft.map((p) => p.stage)) + 1,
  );
  return stages && [...stages].map(([stage, dvVac]) => ({ stage, dvVac }));
}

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
  const hangar = craft.facility === KspEditorFacility.SPH;
  const length = RUNWAY_LENGTHS[launch.siteName];
  if (hangar && steps[0]?.kind !== "take-off") return "no-take-off";
  if (hangar && length === undefined) return "runway";
  if (parts.parts.length === 0) return "no-parts";
  const out = craftParts(parts.parts, physics.parts, false);
  if (typeof out === "string") return out;
  const inCraft = new Set(parts.parts.map((p) => p.id));
  const thrust = physics.parts.some(
    (p) => inCraft.has(p.id) && p.engines.length > 0,
  );
  if (
    !thrust &&
    steps.some((s) => s.kind === "launch" || s.kind === "take-off")
  )
    return "no-thrust";
  const root = out.find((p) => p.id === physics.rootPartId) ?? out[0];
  const roll = hangar
    ? rollGeometry(
        out,
        centreOfMass(out),
        rotate(root.rotation, [0, 1, 0]),
        rotate(root.rotation, [0, 0, -1]),
      )
    : undefined;
  if (typeof roll === "string") return roll;

  /* The game's own name for each resource the craft carries, where the game gives one. */
  const resourceNames: Record<string, string> = {};
  for (const p of physics.parts)
    for (const r of p.resources)
      if (typeof r.displayName === "string" && r.displayName !== "")
        resourceNames[r.name] = r.displayName;
  return {
    craft: {
      name: craft.name,
      rootPartId: physics.rootPartId,
      parts: out,
      aerodynamics: physics.aerodynamics,
    },
    ...(Object.keys(resourceNames).length > 0 ? { resourceNames } : {}),
    body: {
      name: launch.bodyName,
      radius: body.radius,
      mu: body.mu,
      rotationPeriod: body.rotationPeriod,
      atmosphere: launch.atmosphere
        ? {
            ...atmosphereOf(launch.atmosphere),
            ...(body.hasOxygen !== undefined
              ? { hasOxygen: body.hasOxygen }
              : {}),
          }
        : undefined,
    },
    launch: {
      latitude: num(launch.latitude) ?? 0,
      longitude: num(launch.longitude) ?? 0,
      altitude:
        (num(launch.altitude) ?? 0) +
        (roll ? standingOnGround(roll, out) : standingHeight(out, physics)),
      ...(hangar && length !== undefined
        ? { runway: { heading: num(launch.heading) ?? 0, length } }
        : {}),
    },
    plan: { steps },
  };
}

/**
 * The length, in metres, of each runway the model can start a take-off from,
 * by the launch site's name.
 */
const RUNWAY_LENGTHS: Readonly<Record<string, number>> = { Runway: 2_500 };

/** The mass of a part as it stands: its own plus what its tanks hold. */
function weightOf(p: CraftPart): number {
  return p.dryMass + p.resources.reduce((s, r) => s + r.amount * r.density, 0);
}

/** Where a part's mass acts in the craft's frame: its position moved by its own centre of mass offset, turned with it. */
function massPointOf(p: CraftPart): Vec3 {
  if (!p.centreOfMassOffset) return p.position;
  const o = rotate(p.rotation, p.centreOfMassOffset);
  return [p.position[0] + o[0], p.position[1] + o[1], p.position[2] + o[2]];
}

/** The craft's mass and the centre of mass in its own frame, from its parts. */
function massOf(parts: readonly CraftPart[]): { mass: number; centre: Vec3 } {
  let mass = 0;
  let moment: Vec3 = [0, 0, 0];
  for (const p of parts) {
    const m = weightOf(p);
    const at = massPointOf(p);
    mass += m;
    moment = [
      moment[0] + at[0] * m,
      moment[1] + at[1] * m,
      moment[2] + at[2] * m,
    ];
  }
  return {
    mass,
    centre:
      mass > 0
        ? [moment[0] / mass, moment[1] / mass, moment[2] / mass]
        : [0, 0, 0],
  };
}

/** The craft's centre of mass in its own frame, from its parts. */
function centreOfMass(parts: readonly CraftPart[]): Vec3 {
  return massOf(parts).centre;
}

/** How far the craft's centre of mass stands above the ground its wheels meet. */
function standingOnGround(
  roll: RollGeometry,
  parts: readonly CraftPart[],
): number {
  const centre = centreOfMass(parts);
  return (
    centre[0] * roll.up[0] +
    centre[1] * roll.up[1] +
    centre[2] * roll.up[2] -
    roll.ground
  );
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
    ...heatScales(air),
  };
}

/* The air's heating multipliers, only when all three were heard, as the flight model heats parts with none missing. */
function heatScales(air: EditorAtmosphere) {
  const convectionMultiplier = num(air.convectionMultiplier);
  const shockTemperatureMultiplier = num(air.shockTemperatureMultiplier);
  const reentryHeatScale = num(air.reentryHeatScale);
  return convectionMultiplier !== undefined &&
    shockTemperatureMultiplier !== undefined &&
    reentryHeatScale !== undefined
    ? { convectionMultiplier, shockTemperatureMultiplier, reentryHeatScale }
    : {};
}

/**
 * The part's engine in the mode it is in, and the other mode where it changes
 * to it by itself. A part with several engines and no word of its modes is one
 * engine with several, and the first is the mode it starts in.
 */
function enginesOf(
  p: EditorPartPhysics,
): Pick<CraftPart, "engine" | "otherMode"> {
  const modes = p.engineModes;
  const selected = p.engines[modes ? (num(modes.selected) ?? 0) : 0];
  const other = modes?.switchesItself
    ? p.engines[num(modes.other) ?? -1]
    : undefined;
  return {
    engine: selected ? engineOf(selected) : undefined,
    ...(other ? { otherMode: engineOf(other) } : {}),
  };
}

function engineOf(engine: EditorEngine): PartEngine {
  return {
    maxThrust: num(engine.maxThrust) ?? 0,
    thrustLimiter: (num(engine.thrustPercentage) ?? 100) / 100,
    throttleLocked: engine.throttleLocked,
    isp: curveKeys(engine.ispCurve),
    propellants: engine.propellants.map((x) => ({
      name: x.name,
      ratio: num(x.ratio) ?? 0,
    })),
    gimbalRange: num(engine.gimbalRange) ?? 0,
    ...(engine.gimbalPosition
      ? { gimbalPosition: vec(engine.gimbalPosition) }
      : {}),
    ...gimbalOf(engine),
    /* A run steers the gimbal from its centre, so a nozzle the controls had swung when the craft was read is taken back there. */
    thrustPosition: vec(engine.restThrustPosition ?? engine.thrustPosition),
    thrustDirection: vec(engine.restThrustDirection ?? engine.thrustDirection),
    ...((engine.atmCurve ?? []).length > 0
      ? { atmCurve: curveKeys(engine.atmCurve) }
      : {}),
    ...((engine.velCurve ?? []).length > 0
      ? { velCurve: curveKeys(engine.velCurve) }
      : {}),
    ...(num(engine.accelerationSpeed) !== undefined
      ? { accelerationSpeed: num(engine.accelerationSpeed) }
      : {}),
    ...(num(engine.decelerationSpeed) !== undefined
      ? { decelerationSpeed: num(engine.decelerationSpeed) }
      : {}),

    ...(num(engine.flameoutFlow) !== undefined
      ? { flameoutFlow: num(engine.flameoutFlow) }
      : {}),
  };
}

/* How an engine's gimbal is set and turns, only when every figure of it was heard, as the flight model takes an engine's plain range otherwise. */
function gimbalOf(engine: EditorEngine): { gimbal?: PartGimbal } {
  const range = (positive: unknown, negative: unknown) => {
    const [most, least] = [num(positive), num(negative)];
    return most !== undefined && least !== undefined
      ? { positive: most, negative: least }
      : undefined;
  };
  const rangeX = range(
    engine.gimbalRangeXPositive,
    engine.gimbalRangeXNegative,
  );
  const rangeY = range(
    engine.gimbalRangeYPositive,
    engine.gimbalRangeYNegative,
  );
  const limiter = num(engine.gimbalLimiter);
  const responseSpeed = num(engine.gimbalResponseSpeed);
  const { gimbalAxisX, gimbalAxisY, gimbalLock } = engine;
  if (
    !gimbalAxisX ||
    !gimbalAxisY ||
    !rangeX ||
    !rangeY ||
    limiter === undefined ||
    typeof gimbalLock !== "boolean"
  )
    return {};
  return {
    gimbal: {
      axisX: vec(gimbalAxisX),
      axisY: vec(gimbalAxisY),
      rangeX,
      rangeY,
      limiter: limiter / 100,
      locked: gimbalLock,
      ...(responseSpeed !== undefined ? { responseSpeed } : {}),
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
  /* False in the editor, where a part's temperature is not the one it leaves the pad with. */
  temperatures = true,
): CraftPart[] | "part-missing" | "part-unread" {
  const byId = new Map(physics.map((p) => [p.id, p]));
  const out: CraftPart[] = [];
  for (const row of rows) {
    const p = byId.get(row.id);
    if (!p) return "part-missing";
    const density = new Map(p.resources.map((r) => [r.name, num(r.density)]));
    const heatCapacity = new Map(
      p.resources.map((r) => [r.name, num(r.specificHeatCapacity)]),
    );
    const q = p.rotation.map((c) => num(c) ?? 0);
    const rotation: Quat = [q[0], q[1], q[2], q[3] ?? 1];
    const wing = p.liftingSurface;
    const wheel = p.reactionWheel;
    const chute = p.parachute;
    const canopies = p.canopies?.map(canopyOf);
    if (!allRead(canopies)) return "part-unread";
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
      ...(p.inertia ? { inertia: p.inertia.map((x) => num(x) ?? 0) } : {}),
      centreOfPressureOffset: vec(p.centreOfPressureOffset),
      centreOfLiftOffset: vec(p.centreOfLiftOffset),
      stage: num(row.inverseStage) ?? -1,
      resources: Object.entries(row.resources ?? {}).map(([name, r]) => ({
        name,
        amount: num(r.amount) ?? 0,
        maxAmount: num(r.maxAmount) ?? 0,
        density: density.get(name) ?? 0,
        ...(heatCapacity.get(name) !== undefined
          ? { specificHeatCapacity: heatCapacity.get(name) }
          : {}),
      })),
      crossfeed: p.crossfeed,
      ...(row.actionBindings.length > 0
        ? {
            actions: row.actionBindings.map((b) => ({
              label: b.action,
              mask: num(b.groupsMask) ?? 0,
            })),
          }
        : {}),
      dragCube: p.dragCube ? cube(p.dragCube) : undefined,
      ...(p.shroud
        ? {
            shroud: {
              bareDragCube: cube(p.shroud.bareDragCube),
              ...(p.shroud.belowPartId
                ? { belowPartId: p.shroud.belowPartId }
                : {}),
              jettisonedByStage: p.shroud.jettisonedByStage,
            },
          }
        : {}),
      ...(p.colliders ? { colliders: partSolids(p.colliders) } : {}),
      ...(p.shieldedBy ? { shieldedBy: p.shieldedBy } : {}),
      ...(num(p.fairingPanels?.mass) !== undefined
        ? {
            fairingPanels: {
              mass: num(p.fairingPanels?.mass) ?? 0,
              jettisonedByStage: p.fairingPanels?.jettisonedByStage ?? false,
            },
          }
        : {}),
      ...thermalOf(row, p, temperatures),
      ...(num(p.crashTolerance) !== undefined
        ? { crashTolerance: num(p.crashTolerance) }
        : {}),
      angularDrag: num(p.angularDrag) ?? 0,
      bodyLiftMultiplier: num(p.bodyLiftMultiplier) ?? 1,
      ...(p.bodyLiftProviderPartId
        ? { bodyLiftProvider: p.bodyLiftProviderPartId }
        : {}),
      stackAttachments: p.stackAttachments.map((a) => ({
        partId: a.partId,
        direction: vec(a.direction),
      })),
      ...(row.fuelLineTargetId
        ? { fuelLineTargetId: row.fuelLineTargetId }
        : {}),
      ...enginesOf(p),
      liftingSurface: wing
        ? {
            liftCoefficient: num(wing.deflectionLiftCoeff) ?? 0,
            normal: vec(wing.normal),
            internalDrag: wing.useInternalDragModel,
            controlRange: num(wing.ctrlSurfaceRange),
            controlArea: num(wing.ctrlSurfaceArea),
            ignorePitch: wing.ignorePitch ?? undefined,
            ...(wing.liftCurve && wing.liftCurve !== "Default"
              ? { curve: wing.liftCurve }
              : {}),
            ...(wing.omnidirectional === false ? { oneSided: true } : {}),
            ...(wing.perpendicularOnly ? { acrossFlowOnly: true } : {}),
            ...(wing.disableBodyLift === false ? { keepsBodyLift: true } : {}),
            ...(wing.coveringPartId ? { coveredBy: wing.coveringPartId } : {}),
            ...(wing.airbrake
              ? {
                  airbrake: {
                    retractedNormal: vec(wing.airbrake.retractedNormal),
                    deployedNormal: vec(wing.airbrake.deployedNormal),
                    deployed: wing.airbrake.deployed,
                  },
                }
              : {}),
          }
        : undefined,
      reactionWheel: wheel
        ? {
            pitch:
              (num(wheel.pitchTorque) ?? 0) /
              NEWTON_METRES_PER_KILONEWTON_METRE,
            yaw:
              (num(wheel.yawTorque) ?? 0) / NEWTON_METRES_PER_KILONEWTON_METRE,
            roll:
              (num(wheel.rollTorque) ?? 0) / NEWTON_METRES_PER_KILONEWTON_METRE,
          }
        : undefined,
      ...((p.rcs ?? []).length > 0
        ? {
            rcs: (p.rcs ?? []).map((r) => ({
              thrusterPower: num(r.thrusterPower) ?? 0,
              thrustLimiter: (num(r.thrustPercentage) ?? 100) / 100,
              fullThrust: r.fullThrust,
              fullThrustMin: num(r.fullThrustMin) ?? 0,
              isp: curveKeys(r.ispCurve),
              propellants: r.propellants.map((x) => ({
                name: x.name,
                ratio: num(x.ratio) ?? 0,
              })),
              thrusterDirections: r.thrusterDirections.map((d) => vec(d)),
            })),
          }
        : {}),
      wheel: p.wheel
        ? {
            radius: num(p.wheel.radius) ?? 0,
            centre: vec(p.wheel.centre),
            brakeTorque: num(p.wheel.brakeTorque),
            deployed: p.wheel.deployed,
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
              ...openingOf(chute.opening),
              ...safeDeployOf(chute),
            }
          : undefined,
      ...(canopies ? { canopies } : {}),
    });
  }
  return out;
}

/** The game's figures for when an armed canopy may open, or nothing where any of them is missing, which the flight model reads as held shut above a set speed. A canopy that does not say how much risk it opens at opens only when safe, as the game's own default has it. */
function safeDeployOf(
  chute: NonNullable<EditorPartPhysics["parachute"]>,
): Pick<NonNullable<CraftPart["parachute"]>, "safeDeploy"> {
  const figures = {
    maxTemperature: num(chute.chuteMaxTemp),
    safeShare: num(chute.safeMult),
    machBase: num(chute.machHeatMultBase),
    machScalar: num(chute.machHeatMultScalar),
    machPower: num(chute.machHeatMultPow),
  };
  const { maxTemperature, safeShare, machBase, machScalar, machPower } =
    figures;
  if (
    maxTemperature === undefined ||
    safeShare === undefined ||
    machBase === undefined ||
    machScalar === undefined ||
    machPower === undefined
  )
    return {};
  return {
    safeDeploy: {
      maxTemperature,
      safeShare,
      machBase,
      machScalar,
      machPower,
      automatic: num(chute.automateSafeDeploy) ?? 0,
    },
  };
}

/** How a canopy opens, or nothing where the game gave no times, which the flight model reads as opening at once. */
function openingOf(
  opening: NonNullable<EditorPartPhysics["parachute"]>["opening"],
): Pick<NonNullable<CraftPart["parachute"]>, "opening"> {
  const figures = {
    semiSeconds: num(opening?.semiDeploySeconds),
    fullSeconds: num(opening?.deploySeconds),
    curve: num(opening?.curve),
  };
  return known(figures) ? { opening: figures } : {};
}

const allRead = (
  canopies: readonly (PartCanopy | undefined)[] | undefined,
): canopies is readonly PartCanopy[] | undefined =>
  !canopies?.includes(undefined);

/** A canopy as the flight model reads it, or nothing when the game could not give its figures. */
function canopyOf(c: EditorCanopy): PartCanopy | undefined {
  const dragCoefficient = num(c.dragCoefficient);
  const partOpenArea = num(c.partOpenArea);
  const openArea = num(c.openArea);
  const partOpenSeconds = num(c.partOpenSeconds);
  const openSeconds = num(c.openSeconds);
  const opensFullyBelow = num(c.deployAltitude);
  const minPressure = num(c.minAirPressureToOpen);
  const opensBelow = num(c.opensBelow);
  const cutsBelow = num(c.cutAltitude);
  const delaySeconds = num(c.delaySeconds);
  if (
    dragCoefficient === undefined ||
    partOpenArea === undefined ||
    openArea === undefined ||
    partOpenSeconds === undefined ||
    openSeconds === undefined ||
    opensFullyBelow === undefined ||
    delaySeconds === undefined ||
    (minPressure === undefined && opensBelow === undefined)
  )
    return undefined;
  return {
    dragCoefficient,
    partOpenArea,
    openArea,
    partOpenSeconds,
    openSeconds,
    ...(minPressure !== undefined ? { minPressure } : { opensBelow }),
    opensFullyBelow,
    ...(cutsBelow !== undefined ? { cutsBelow } : {}),
    delaySeconds,
    ...(c.descendingOnly ? { descendingOnly: true } : {}),
  };
}

/**
 * A part's heat figures as the flight model reads them, or nothing when the
 * stream sent none or the part's temperature limits are missing.
 */
function thermalOf(
  row: VesselPart,
  p: EditorPartPhysics,
  temperatures: boolean,
): Pick<CraftPart, "thermal"> {
  const t = p.thermal;
  if (!t) return {};
  /* A part missing any figure has no temperature in the run, rather than one worked from stock stand-ins. */
  const figures = {
    maxTemp: num(row.maxTemp),
    skinMaxTemp: num(row.skinMaxTemp),
    thermalMassModifier: num(t.thermalMassModifier),
    skinThermalMassModifier: num(t.skinThermalMassModifier),
    skinMassPerArea: num(t.skinMassPerArea),
    heatConductivity: num(t.heatConductivity),
    skinInternalConductionMult: num(t.skinInternalConductionMult),
    skinSkinConductionMult: num(t.skinSkinConductionMult),
    heatConvectiveConstant: num(t.heatConvectiveConstant),
    emissiveConstant: num(t.emissiveConstant),
    absorptiveConstant: num(t.absorptiveConstant),
  };
  if (!known(figures)) return {};
  const a = t.ablator;
  let ablator: NonNullable<CraftPart["thermal"]>["ablator"];
  if (a) {
    const shield = {
      lossExp: num(a.lossExp),
      lossConst: num(a.lossConst),
      pyrolysisLossFactor: num(a.pyrolysisLossFactor),
      ablationTempThresh: num(a.ablationTempThresh),
      reentryConductivity: num(a.reentryConductivity),
    };
    if (!known(shield)) return {};
    ablator = {
      resource: a.resource,
      ...shield,
      ...(a.nodeDirection ? { nodeDirection: vec(a.nodeDirection) } : {}),
    };
  }
  const temperature = temperatures ? num(row.currentTemp) : undefined;
  const skinTemperature = temperatures ? num(row.skinTemp) : undefined;
  return {
    thermal: {
      ...figures,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(skinTemperature !== undefined ? { skinTemperature } : {}),
      shieldedFromAirstream: t.shieldedFromAirstream,
      ...(ablator ? { ablator } : {}),
    },
  };
}

function known<T extends Record<string, number | undefined>>(
  figures: T,
): figures is { [K in keyof T]: number } & T {
  return Object.values(figures).every((v) => v !== undefined);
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
    const m = weightOf(p);
    mass += m;
    moment += along(massPointOf(p)) * m;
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
  const { mass, centre } = massOf(input.craft.parts);
  const dry = input.craft.parts.reduce((s, p) => s + p.dryMass, 0);
  const game = num(craft.mass) ?? 0;
  const gameDry = num(craft.dryMass) ?? 0;
  const c = craft.centreOfMass ? vec(craft.centreOfMass) : undefined;
  return {
    mass: game > 0 ? Math.abs(mass - game) / game : 0,
    dryMass: gameDry > 0 ? Math.abs(dry - gameDry) / gameDry : 0,
    centre:
      c && mass > 0
        ? Math.hypot(centre[0] - c[0], centre[1] - c[1], centre[2] - c[2])
        : undefined,
  };
}
