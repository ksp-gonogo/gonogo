// @vitest-environment node

import {
  type PlanStep,
  type PredictedSample,
  type PredictionRun,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predictionInput } from "../planning/editorAdapter";
import { editorReadings } from "../planning/editorFixture";
import { ResidualEnvelope } from "./envelope";
import { runFromRelay } from "./relay";
import { liveRunOf } from "./runOf";

/** Where a member of the engine's run goes in the run a station is sent, or why it goes nowhere. */
type Published = { column: string } | { part: string } | { not: string };

type Sample = PredictedSample;

/*
 * Every figure of a sample, by the group the engine keeps it in. The types
 * make each record complete, so a figure the engine gains has to be given a
 * column here or a reason before this file compiles.
 */
const FLIGHT: Record<keyof Sample["flight"], Published> = {
  latitude: { column: "figures.latitude" },
  longitude: { column: "figures.longitude" },
  altitudeAsl: { column: "altitudeAsl" },
  verticalSpeed: { column: "figures.verticalSpeed" },
  surfaceSpeed: { column: "figures.surfaceSpeed" },
  orbitalSpeed: { column: "orbitalSpeed" },
  gForce: { column: "figures.gForce" },
  dynamicPressureKPa: { column: "figures.dynamicPressureKPa" },
  mach: { column: "figures.mach" },
  atmDensity: { column: "figures.atmDensity" },
  atmosphericTemperature: { column: "figures.atmosphericTemperature" },
};

const ORBIT: Record<keyof Sample["orbit"], Published> = {
  sma: { column: "sma" },
  ecc: { column: "ecc" },
  inc: { column: "inc" },
  lan: { column: "lan" },
  argPe: { column: "argPe" },
  meanAnomalyAtEpoch: { column: "meanAnomalyAtEpoch" },
  timeToAp: { column: "figures.timeToAp" },
  timeToPe: { column: "figures.timeToPe" },
  apoapsis: {
    not: "no Topic field reads it: the semi-major axis and eccentricity sent give it",
  },
  periapsis: {
    not: "no Topic field reads it: the semi-major axis and eccentricity sent give it",
  },
  mu: { column: "mu" },
};

const PROPULSION: Record<keyof Sample["propulsion"], Published> = {
  totalMass: { column: "figures.totalMass" },
  dryMass: { column: "figures.dryMass" },
  currentThrust: { column: "figures.currentThrust" },
  availableThrust: { column: "figures.availableThrust" },
  massFlow: { column: "figures.massFlow" },
};

const CONTROL: Record<keyof Sample["control"], Published> = {
  throttle: { column: "figures.throttle" },
  pitch: { column: "figures.pitchInput" },
  yaw: { column: "figures.yawInput" },
  roll: { column: "figures.rollInput" },
};

const ATTITUDE: Record<keyof Sample["attitude"], Published> = {
  heading: { column: "figures.heading" },
  pitch: { column: "figures.pitch" },
  roll: {
    not: "no widget draws a roll read from the live run",
  },
  angleOfAttack: { column: "figures.angleOfAttack" },
};

const STRUCTURE: Record<keyof Sample["structure"], Published> = {
  currentStage: { column: "figures.currentStage" },
  partCount: { column: "figures.partCount" },
};

const SUMMARY: Record<keyof Sample["dv"]["summary"], Published> = {
  stageCount: { column: "figures.stageCount" },
  totalDvVac: { column: "figures.totalDvVac" },
  totalDvActual: { column: "figures.totalDvActual" },
};

const THERMAL: Record<keyof NonNullable<Sample["thermal"]>, Published> = {
  parts: {
    not: "temperatures by part belong to vessel.parts, which the live run does not carry forward",
  },
  maxSkinTempRatio: { column: "figures.maxSkinTempRatio" },
  maxInternalTempRatio: { column: "figures.maxInternalTempRatio" },
  hottestPartId: {
    not: "the hottest part is a part of vessel.parts, which the live run does not carry forward",
  },
  heatShieldTemp: { column: "figures.heatShieldTemp" },
  heatShieldFlux: { column: "figures.heatShieldFlux" },
};

const SAMPLE: Record<
  Exclude<
    keyof Sample,
    | "flight"
    | "orbit"
    | "propulsion"
    | "control"
    | "attitude"
    | "structure"
    | "thermal"
  >,
  Published
> = {
  t: { column: "t" },
  body: { column: "body" },
  state: {
    not: "sent as position and velocity on the game's axes, and only by a run that was given the turn onto them, which this flight was not",
  },
  resources: { column: "resources" },
  tanks: {
    not: "amounts by part belong to vessel.parts, which the live run does not carry forward",
  },
  dv: { column: "dvStages" },
  modules: {
    not: "the states of engines and parachutes belong to vessel.parts, which the live run does not carry forward",
  },
};

const RUN: Record<keyof PredictionRun, Published> = {
  run: { not: "the live run flies one run, so it has no number among others" },
  weight: {
    not: "the live run flies one run, so it has no weight among others",
  },
  draws: { not: "the live run flies one run at the model's own figures" },
  track: { not: "the samples sent carry the same path" },
  samples: { part: "columns" },
  stages: { part: "events" },
  parachutes: { part: "events" },
  chuteSafe: { part: "chuteSafe" },
  peakHeat: { part: "peakHeat" },
  apex: { part: "events" },
  outcome: { part: "outcome" },
  steps: { not: "the live run flies no plan, so it has no steps of one" },
  events: { part: "events" },
  departedAt: {
    not: "a finding about a pilot holding an attitude, which no Topic field reads",
  },
  maxAngleOfAttack: {
    not: "no Topic field reads it: the angle at each sample is sent",
  },
  error: { part: "endReason" },
  arrival: {
    not: "a finding about a planned transfer, and the live run flies no plan",
  },
  declinedCorrection: {
    not: "a finding about a planned transfer, and the live run flies no plan",
  },
  transferBurn: {
    not: "a finding about a planned transfer, and the live run flies no plan",
  },
  resources: { part: "stores" },
  refused: { part: "endReason" },
  notPredicted: {
    not: "a finding about a pilot flying the plan, and the live run flies no plan",
  },
  attitudeHeldFrom: { not: "no Topic field reads it" },
  coast: { not: "no Topic field reads it" },
  coasts: {
    not: "seeds the engine flies a planned run on from, which a station flies none of",
  },
  burns: {
    not: "seeds the engine flies a planned run on from, which a station flies none of",
  },
  takeoff: {
    not: "a finding about a planned take-off, and the live run flies no plan",
  },
  controlBands: { not: "no Topic field reads it" },
  devices: { not: "no Topic field reads it" },
  unknown: { part: "events" },
};

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
];

async function sent(over: Partial<PredictionRun> = {}) {
  const { craft, parts, physics, launch, body } =
    editorReadings("editor-two-stage");
  const input = predictionInput(craft, parts, physics, launch, body, steps);
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { paths: keplerSource, batches: 0 });
  if (!prediction) throw new Error("cancelled");
  const run = { ...prediction.runs[prediction.centre], ...over };
  const relayed = liveRunOf({
    run,
    baseUt: 0,
    spanReason: "the flight was predicted this far",
    spanBound: false,
    gaps: [],
    indexOfBody: (name) => (name === "Kerbin" ? 1 : undefined),
    envelope: new ResidualEnvelope(),
    regime: { depth: 0, throttle: 0, resting: false },
    generation: 1,
  }).relayed();
  return { run, relayed: JSON.parse(JSON.stringify(relayed)) };
}

const at = (held: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (inner, key) =>
        inner !== null && typeof inner === "object"
          ? (inner as Record<string, unknown>)[key]
          : undefined,
      held,
    );

describe("what the live run sends of the run the engine flew", () => {
  it("sends a column for every figure of a sample it names one for", async () => {
    const { relayed } = await sent();
    const named = [
      FLIGHT,
      ORBIT,
      PROPULSION,
      CONTROL,
      ATTITUDE,
      STRUCTURE,
      SUMMARY,
      THERMAL,
      SAMPLE,
    ].flatMap((group) => Object.entries(group));
    const absent = named
      .filter(
        ([, to]) =>
          "column" in to && at(relayed.columns, to.column) === undefined,
      )
      .map(([figure]) => figure);
    expect(absent).toEqual([]);
    for (const [figure, to] of named)
      if ("not" in to) expect(to.not, figure).toMatch(/\S/);
  });

  it("names every figure the engine's sample holds", async () => {
    const { run } = await sent();
    const sample = run.samples[5];
    const groups: Record<string, Record<string, Published>> = {
      flight: FLIGHT,
      orbit: ORBIT,
      propulsion: PROPULSION,
      control: CONTROL,
      attitude: ATTITUDE,
      structure: STRUCTURE,
      thermal: THERMAL,
    };
    const unnamed: string[] = [];
    for (const [key, held] of Object.entries(sample)) {
      const group = groups[key];
      if (!group) {
        if (!(key in SAMPLE)) unnamed.push(key);
        continue;
      }
      for (const figure of Object.keys(held))
        if (!(figure in group)) unnamed.push(`${key}.${figure}`);
    }
    for (const figure of Object.keys(sample.dv.summary))
      if (!(figure in SUMMARY)) unnamed.push(`dv.summary.${figure}`);
    expect(unnamed).toEqual([]);
  });

  it("sends a part for every member of the run it names one for", async () => {
    const { run, relayed } = await sent();
    const unnamed = Object.keys(run).filter((member) => !(member in RUN));
    expect(unnamed).toEqual([]);
    /* A part that holds what this flight had: its samples, its staging and apex, and how it ended. */
    for (const part of ["columns", "events", "outcome", "endReason"])
      expect(relayed[part], part).toBeDefined();
    const parts = new Set(
      Object.values(RUN).flatMap((to) => ("part" in to ? [to.part] : [])),
    );
    expect([...parts].sort()).toEqual(
      [
        "chuteSafe",
        "columns",
        "endReason",
        "events",
        "outcome",
        "peakHeat",
        "stores",
      ].sort(),
    );
    for (const [member, to] of Object.entries(RUN))
      if ("not" in to) expect(to.not, member).toMatch(/\S/);
  });

  it("sends each staging and the highest point as events, in the order they happen, and how the flight ends", async () => {
    const { run, relayed } = await sent();
    const held = runFromRelay(relayed);
    const events = held.events ?? [];
    expect(
      events.filter((e) => e.kind === "stage").map((e) => e.stage),
    ).toEqual(run.stages.map((mark) => mark.stage));
    expect(events.map((e) => e.ut)).toEqual(
      [...events.map((e) => e.ut)].sort((a, b) => a - b),
    );
    const apex = events.find((e) => e.kind === "apex");
    expect(apex).toMatchObject({ ut: run.apex.t, altitude: run.apex.altitude });
    expect(held.outcome?.kind).toBe(run.outcome.kind);
    expect(held.outcome?.ut).toBe(run.outcome.t);
  });

  it("sends the most a parachute loads the craft by with its opening, and nothing where the run does not say", async () => {
    const mark = { partId: "9", altitude: 1_000, speed: 190 };
    const { relayed } = await sent({
      parachutes: [
        { ...mark, t: 20, state: "semi-deployed" },
        {
          ...mark,
          t: 30,
          state: "deployed",
          peakLoad: { t: 31.2, load: 11.5 },
        },
      ],
    });
    const opened = runFromRelay(relayed).events?.filter(
      (e) => e.kind === "parachute",
    );
    expect(opened).toEqual([
      { kind: "parachute", ut: 20, opening: "semi-deployed" },
      { kind: "parachute", ut: 30, opening: "deployed", peakLoad: 11.5 },
    ]);
  });
});
