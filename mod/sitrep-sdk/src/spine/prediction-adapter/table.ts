import type { TopicPayload } from "../../topics";
import type { RunColumn } from "./instant";

/** A Topic field a prediction run answers, and the column of the run it is read from. */
export interface PredictedField {
  /** The column of {@link RunInstant} the field is read from. */
  readonly column: RunColumn;
  /** For a column that is a list: the member of each entry this field is. */
  readonly key?: string;
  /** The unit the figure is in, for a field the contract carries as a value with a unit. */
  readonly unit?: string;
  /** How the column's figures are laid out: a single figure when absent, or three figures as `x`, `y` and `z`. */
  readonly shape?: "vector";
  /**
   * What is done to the column before it is the field. `own-port` moves the
   * reading's own figure by how the column moved since the reading and turns
   * the move onto the own port's axes; `length` is the length of the vector
   * that gives; `port-alignment` is the dot product of the two ports' docking
   * axes, each turned on at the rate its craft was read turning.
   */
  readonly via?: "own-port" | "own-port-length" | "port-alignment";
}

/** A Topic field no prediction run answers, and why. */
export interface UnpredictedField {
  readonly notPredicted: string;
}

export type PredictionFieldRow = PredictedField | UnpredictedField;

type Entry<Payload> = Payload extends readonly (infer Item)[] ? Item : Payload;

/** One row for every field of a Topic's payload, or of each entry where the payload is a list. */
type TopicRows<Topic extends keyof TopicPayloadMapLike> = {
  readonly [Field in keyof Required<
    Entry<NonNullable<TopicPayload<Topic>>>
  >]: PredictionFieldRow;
};

type TopicPayloadMapLike = {
  [Topic in PredictedTopic]: TopicPayload<Topic>;
};

const from = (
  column: RunColumn,
  unit?: string,
  rest: Pick<PredictedField, "shape" | "via" | "key"> = {},
): PredictedField => ({
  column,
  ...(unit === undefined ? {} : { unit }),
  ...rest,
});
const vector = (
  column: RunColumn,
  unit: string,
  via?: PredictedField["via"],
): PredictedField =>
  from(column, unit, { shape: "vector", ...(via ? { via } : {}) });
const stage = (key: string, unit?: string): PredictedField =>
  from("dvStages", unit, { key });
const not = (notPredicted: string): UnpredictedField => ({ notPredicted });

const META = not("says how the reading was made, which a run does not make");
const OBSERVED = "a fact of the reading the run is flown from, not of the run";

/** The Topics a prediction run answers fields of. */
export const PREDICTED_TOPICS = [
  "vessel.identity",
  "vessel.parts",
  "vessel.flight",
  "vessel.orbit",
  "vessel.orbit.truth",
  "vessel.propulsion",
  "vessel.control",
  "vessel.structure",
  "vessel.attitude",
  "vessel.resources",
  "dv.stages",
  "dv.summary",
  "vessel.target",
  "vessel.dock",
  "comms.delay",
  "vessel.thermal",
] as const;

export type PredictedTopic = (typeof PREDICTED_TOPICS)[number];

/**
 * The field table: every field of every Topic a prediction run answers, each
 * with the column of the run it is read from or the reason no run answers it.
 * The live run and Planning both read their Topic values through it, so a field
 * has one producer and the two cannot differ.
 *
 * The compiler holds it complete: a field the contract gains fails to compile
 * here until it has a row.
 */
export const PREDICTION_FIELDS: {
  readonly [Topic in PredictedTopic]: TopicRows<Topic>;
} = {
  "vessel.identity": {
    vesselId: not(OBSERVED),
    name: not(OBSERVED),
    vesselType: not(OBSERVED),
    situation: from("situation"),
    onGround: not(
      "the situation the run states already says it, with no bounces in it",
    ),
    parentBodyIndex: from("referenceBodyIndex"),
    launchUt: not(
      "the run states when the craft launched only through the plan that flies it",
    ),
    meta: META,
  },
  "vessel.parts": {
    parts: from("parts"),
    meta: META,
  },
  "vessel.flight": {
    latitude: from("latitude", "°"),
    longitude: from("longitude", "°"),
    altitudeAsl: from("altitudeAsl", "m"),
    altitudeAslCentreOfMass: not(
      "the run flies the craft as one point, with no height of its own for the centre of mass",
    ),
    altitudeTerrain: from("altitudeTerrain", "m"),
    verticalSpeed: from("verticalSpeed", "m/s"),
    surfaceSpeed: from("surfaceSpeed", "m/s"),
    orbitalSpeed: from("orbitalSpeed", "m/s"),
    gForce: from("gForce", "g"),
    dynamicPressureKPa: from("dynamicPressureKPa", "kPa"),
    mach: from("mach", "1"),
    atmDensity: from("atmDensity", "kg/m³"),
    externalTemperature: not(
      "the run models no heating of the air at the hull",
    ),
    atmosphericTemperature: from("atmosphericTemperature", "K"),
    meta: META,
  },
  "vessel.orbit": {
    referenceBodyIndex: from("referenceBodyIndex"),
    sma: from("sma", "m"),
    ecc: from("ecc", "1"),
    inc: from("inc", "°"),
    lan: from("lan", "°"),
    argPe: from("argPe", "°"),
    meanAnomalyAtEpoch: from("meanAnomalyAtEpoch", "rad"),
    epoch: from("ut", "ut"),
    mu: from("mu", "m³/s²"),
    timeToAp: from("timeToAp", "s"),
    timeToPe: from("timeToPe", "s"),
    encounter: not("the run states a change of body as an event of its own"),
    patches: not("the run flies one path, and states no patches beyond it"),
    horizon: not("how far the game's own propagation holds is the game's"),
    meta: META,
  },
  "vessel.orbit.truth": {
    position: vector("position", "m"),
    velocity: vector("velocity", "m/s"),
    frameRotating: not(OBSERVED),
    meta: META,
  },
  "vessel.propulsion": {
    totalMass: from("totalMass", "t"),
    dryMass: from("dryMass", "t"),
    currentThrust: from("currentThrust", "kN"),
    availableThrust: from("availableThrust", "kN"),
    availableThrustKnown: not("the thrust a run states is always known"),
    massFlow: from("massFlow", "kg/s"),
    thrustStartedUt: not("the run states burns as events of its own"),
    lastThrustEndUt: not("the run states burns as events of its own"),
    thrustBuildUp: not(OBSERVED),
    meta: META,
  },
  "vessel.control": {
    sas: not("a commanded state, which the run holds as it was read"),
    sasAvailable: not("a commanded state, which the run holds as it was read"),
    sasUnavailableReason: not("the game's own wording"),
    sasMode: not("a commanded state, which the run holds as it was read"),
    speedMode: not("a display setting of the game"),
    sasModesAvailable: not("a fact of the craft's parts and crew"),
    rcs: not("a commanded state, which the run holds as it was read"),
    gear: not("a commanded state, which the run holds as it was read"),
    brakes: not("a commanded state, which the run holds as it was read"),
    lights: not("a commanded state, which the run holds as it was read"),
    abort: not("a commanded state, which the run holds as it was read"),
    precisionControl: not("a setting of the pilot's controls"),
    flyByWire: not("a setting of the pilot's controls"),
    throttle: from("throttle", "ratio"),
    pitch: from("pitchInput", "1"),
    yaw: from("yawInput", "1"),
    roll: from("rollInput", "1"),
    translationX: not("the run applies no translation"),
    translationY: not("the run applies no translation"),
    translationZ: not("the run applies no translation"),
    actionGroups: from("actionGroups"),
    meta: META,
  },
  "vessel.structure": {
    currentStage: from("currentStage"),
    partCount: from("partCount", "count"),
    meta: META,
  },
  "vessel.attitude": {
    pitch: from("pitch", "°"),
    heading: from("heading", "°"),
    roll: not("the run steers where the craft points, and holds no roll"),
    pitchRootFrame: not("the run holds no attitude of the root part"),
    headingRootFrame: not("the run holds no attitude of the root part"),
    rollRootFrame: not("the run holds no attitude of the root part"),
    pitchRate: not("the run states where the craft points, not how it turns"),
    yawRate: not("the run states where the craft points, not how it turns"),
    rollRate: not("the run states where the craft points, not how it turns"),
    sceneTurnsBelow: not(OBSERVED),
    angleOfAttack: from("angleOfAttack", "°"),
    meta: META,
  },
  "vessel.resources": {
    resources: from("resources"),
    meta: META,
  },
  "dv.stages": {
    stage: stage("stage"),
    dvVac: stage("dvVac", "m/s"),
    dvAsl: not(
      "the run works each stage out in vacuum and in the air it is in",
    ),
    dvActual: stage("dvActual", "m/s"),
    burnTime: stage("burnTime", "s"),
    twrVac: not("a ratio of two figures the entry already carries"),
    twrAsl: not("a ratio of two figures the entry already carries"),
    twrActual: not("a ratio of two figures the entry already carries"),
    thrustVac: stage("thrustVac", "kN"),
    thrustAsl: not(
      "the run works each stage out in vacuum and in the air it is in",
    ),
    thrustActual: stage("thrustActual", "kN"),
    startMass: stage("startMass", "t"),
    endMass: stage("endMass", "t"),
    dryMass: not("the run states a stage by the mass it starts and ends at"),
    fuelMass: not("the run states a stage by the mass it starts and ends at"),
    resources: stage("resources"),
    thrustBuildUp: not(OBSERVED),
  },
  "dv.summary": {
    stageCount: from("stageCount", "count"),
    totalDvVac: from("totalDvVac", "m/s"),
    totalDvAsl: not("the run works Δv out in vacuum and in the air it is in"),
    totalDvActual: from("totalDvActual", "m/s"),
    totalBurnTime: not("the sum of the stage entries' own burn times"),
  },
  "vessel.target": {
    name: not(OBSERVED),
    kind: not(OBSERVED),
    vesselId: not(OBSERVED),
    bodyIndex: not(OBSERVED),
    partId: not(OBSERVED),
    relativePosition: vector("targetRelativePosition", "m"),
    relativeVelocity: vector("targetRelativeVelocity", "m/s"),
    orbitRelativePosition: vector("targetOrbitRelativePosition", "m"),
    orbitRelativeVelocity: vector("targetOrbitRelativeVelocity", "m/s"),
    sceneTurn: not(OBSERVED),
    sceneTurnsBelow: not(OBSERVED),
    orbit: not(
      "the run flies one craft, and places the target from its record",
    ),
    closestApproach: not(
      "the game's own search, which the run does not repeat",
    ),
    meta: META,
  },
  "vessel.dock": {
    relativePosition: vector("targetRelativePosition", "m", "own-port"),
    relativeVelocity: vector("targetRelativeVelocity", "m/s", "own-port"),
    distance: from("targetRelativePosition", "m", { via: "own-port-length" }),
    forwardDot: from("targetRelativePosition", "1", {
      via: "port-alignment",
    }),
    ownPortState: not(OBSERVED),
    targetPortState: not(OBSERVED),
    targetVesselPersistentId: not(OBSERVED),
    targetPortPersistentId: not(OBSERVED),
    ownPortRight: not("the run turns neither port"),
    ownPortUp: not("the run turns neither port"),
    ownPortForward: not("the run turns neither port"),
    targetLoaded: not(OBSERVED),
    targetSasOn: not(OBSERVED),
    targetSasMode: not(OBSERVED),
    targetTranslating: not(OBSERVED),
    targetPortForward: not(OBSERVED),
    ownAngularVelocity: not(OBSERVED),
    targetAngularVelocity: not(
      "where the target's port sits about its centre of mass is not stated, so its turn moves no figure",
    ),
    meta: META,
  },
  "comms.delay": {
    oneWaySeconds: from("oneWaySeconds", "s"),
    source: from("delaySource"),
    meta: META,
  },
  "vessel.thermal": {
    maxSkinTempRatio: from("maxSkinTempRatio", "ratio"),
    maxInternalTempRatio: from("maxInternalTempRatio", "ratio"),
    hottestPart: not(
      "the run states each part's temperatures on vessel.parts, and the hottest by its ratios here",
    ),
    heatShieldTemp: from("heatShieldTemp", "K"),
    heatShieldFlux: from("heatShieldFlux", "kW"),
    hottestEngineTemp: not("the run leaves out the heat engines make"),
    hottestEngineMaxTemp: not("the run leaves out the heat engines make"),
    hottestEngineTempRatio: not("the run leaves out the heat engines make"),
    anyEnginesOverheating: not("the run leaves out the heat engines make"),
    meta: META,
  },
};

/** Whether `topic` is one a prediction run answers fields of. */
export function isPredictedTopic(topic: string): topic is PredictedTopic {
  return Object.hasOwn(PREDICTION_FIELDS, topic);
}

/** The fields of `topic` a run answers, each with its row, in the table's order. */
export function answeredRows(
  topic: PredictedTopic,
): readonly (readonly [field: string, row: PredictedField])[] {
  const rows: (readonly [string, PredictedField])[] = [];
  for (const [field, row] of Object.entries<PredictionFieldRow>(
    PREDICTION_FIELDS[topic],
  ))
    if ("column" in row) rows.push([field, row]);
  return rows;
}
