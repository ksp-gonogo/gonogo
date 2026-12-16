// @vitest-environment node

import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  answeredRows,
  everyPredictedField,
  instantOfLiveRun,
  isPredictedTopic,
  PREDICTED_TOPICS,
  type RunColumn,
  wireFields,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { predictionInput } from "../planning/editorAdapter";
import { editorReadings } from "../planning/editorFixture";
import { planningFrames } from "../planning/predictedFrames";
import { ResidualEnvelope } from "./envelope";
import { runFromRelay } from "./relay";
import { liveRunOf } from "./runOf";
import { cutRun, joinRun } from "./runPieces";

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

/** What Planning adds to a Topic beside the run's own figures: the game's propagation fields, stated as a predicted flight has them. */
const PLANNING_ONLY: Readonly<Record<string, readonly string[]>> = {
  "vessel.orbit": ["patches", "horizon"],
  "vessel.identity": ["vesselId", "name", "vesselType", "launchUt"],
};

/**
 * The columns the table reads that a live run does not carry. The craft's
 * action groups are a fact of its readings, which the reckoning of
 * `vessel.control` leaves as received. Its height above the ground is held by
 * a run given the ground along its track, which a span's run is and the
 * standing run is not.
 */
const NOT_LIVE_YET: readonly RunColumn[] = [
  "actionGroups",
  "altitudeTerrain",
  "parts",
  "situation",
];

/** Columns of the table this flight has nothing to say for: it has no target, no route home, no turn onto the game's axes, and its recording carries no part's thermal figures. */
const NOT_IN_THIS_FLIGHT: readonly RunColumn[] = [
  "delaySource",
  "heatShieldFlux",
  "heatShieldTemp",
  "maxInternalTempRatio",
  "maxSkinTempRatio",
  "oneWaySeconds",
  "position",
  "targetOrbitRelativePosition",
  "targetOrbitRelativeVelocity",
  "targetRelativePosition",
  "targetRelativeVelocity",
  "velocity",
];

interface Frame {
  topic: string;
  payload: Record<string, unknown> | Record<string, unknown>[];
  meta: { validAt: number };
}

async function flown() {
  const { craft, parts, physics, launch, body } =
    editorReadings("editor-two-stage");
  const input = predictionInput(craft, parts, physics, launch, body, steps);
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { paths: keplerSource, batches: 0 });
  if (!prediction) throw new Error("cancelled");
  const run = prediction.runs[prediction.centre];
  const frames: Frame[] = planningFrames({
    baseUt: 0,
    craft,
    parts,
    body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
    run,
    steps,
  }).frames.map((f) => JSON.parse(f));
  /* The live run as a screen that flew none of its own holds it: through the relay's columns and back. */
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
  /* It is sent nearest first in pieces, each of which crosses as JSON and is joined to the pieces before it. */
  const { head, tails } = cutRun(relayed);
  expect(tails.length).toBeGreaterThan(0);
  const sent = <Piece>(piece: Piece): Piece =>
    JSON.parse(JSON.stringify(piece));
  const live = runFromRelay(
    tails.reduce((held, tail) => joinRun(held, sent(tail)), sent(head).head),
  );
  return { run, frames, live };
}

describe("one flight read by the live run and by Planning", () => {
  it("gives the same figure for every field the live run carries, at every sample Planning frames", async () => {
    const { run, frames, live } = await flown();
    const sampled = new Set(run.samples.map((s) => s.t));
    let compared = 0;
    for (const frame of frames) {
      if (!isPredictedTopic(frame.topic)) continue;
      if (frame.meta.validAt === 0 || !sampled.has(frame.meta.validAt))
        continue;
      const instant = instantOfLiveRun(live, frame.meta.validAt);
      if (!instant) throw new Error(`no live instant at ${frame.meta.validAt}`);
      const fromLive = wireFields(frame.topic, instant);
      if (Array.isArray(fromLive) || Array.isArray(frame.payload)) {
        expect(fromLive, `${frame.topic} at ${frame.meta.validAt}`).toEqual(
          frame.payload,
        );
        compared += 1;
        continue;
      }
      for (const [field, figure] of Object.entries(fromLive)) {
        const said = `${frame.topic} ${field} at ${frame.meta.validAt}`;
        const framed = frame.payload[field];
        /* The live run interpolates between its columns, which costs the last digits of a figure even at a sample's own time. */
        if (typeof figure === "number" && typeof framed === "number")
          expect(
            Math.abs(framed - figure),
            `${said}: ${framed} against ${figure}`,
          ).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(figure)));
        else expect(framed, said).toEqual(figure);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(1_000);
  });

  it("frames, in Planning, only fields the table reads from the run", async () => {
    const { frames } = await flown();
    for (const frame of frames) {
      if (!isPredictedTopic(frame.topic) || frame.meta.validAt === 0) continue;
      const rows = new Set(answeredRows(frame.topic).map(([field]) => field));
      const extra = PLANNING_ONLY[frame.topic] ?? [];
      for (const entry of [frame.payload].flat())
        for (const field of Object.keys(entry))
          expect(
            rows.has(field) || extra.includes(field),
            `${frame.topic} ${field}`,
          ).toBe(true);
    }
  });

  it("frames every Topic the table reads from the run alone", async () => {
    const { frames } = await flown();
    const framed = new Set(frames.map((f) => f.topic));
    const fromTheRunAlone = PREDICTED_TOPICS.filter((topic) =>
      answeredRows(topic).some(
        ([, row]) => !NOT_IN_THIS_FLIGHT.includes(row.column),
      ),
    );
    expect(fromTheRunAlone.filter((topic) => !framed.has(topic))).toEqual([]);
  });

  it("names every column the live run does not carry yet", async () => {
    const { run, live } = await flown();
    const instant = instantOfLiveRun(live, run.samples[5].t);
    const missing = new Set<RunColumn>();
    for (const { row } of everyPredictedField())
      if (
        instant?.[row.column] === undefined &&
        !NOT_IN_THIS_FLIGHT.includes(row.column)
      )
        missing.add(row.column);
    expect([...missing].sort()).toEqual([...NOT_LIVE_YET].sort());
  });

  it("sends each stage's resources on dv.stages", async () => {
    const { frames } = await flown();
    const flying = frames.filter(
      (f) => f.topic === "dv.stages" && f.meta.validAt > 0,
    );
    expect(flying.length).toBeGreaterThan(0);
    for (const frame of flying)
      for (const stage of [frame.payload].flat())
        expect(stage.resources).toBeTypeOf("object");
    expect([flying[0].payload].flat()[0].resources).toMatchObject({
      LiquidFuel: { current: expect.any(Number), max: expect.any(Number) },
    });
    const fuel = Object([flying[0].payload].flat()[0].resources).LiquidFuel;
    expect(fuel.current).toBeGreaterThan(0);
    expect(fuel.max).toBeGreaterThanOrEqual(fuel.current);
  });

  it("re-sends a part in flight without the temperatures the editor read, and with the module states the run gives it in place of the editor's", async () => {
    const { run, frames } = await flown();
    const parts = frames.filter(
      (f) => f.topic === "vessel.parts" && f.meta.validAt > 0,
    );
    expect(parts.length).toBeGreaterThan(0);
    const engineStates = new Set<string>();
    for (const frame of parts) {
      const at = frame.meta.validAt;
      const modules = run.samples.filter((s) => s.t <= at).at(-1)?.modules;
      const sent = frame.payload as {
        parts: {
          id: string;
          moduleStates?: { type: string; state: string }[];
        }[];
      };
      for (const part of sent.parts) {
        expect(part).not.toHaveProperty("currentTemp");
        expect(part).not.toHaveProperty("skinTemp");
        const engine = modules?.engines[part.id];
        const parachute = modules?.parachutes[part.id];
        const types = [
          ...(engine ? ["engine"] : []),
          ...(parachute ? ["parachute"] : []),
        ];
        expect(
          part.moduleStates?.map((m) => m.type),
          `${part.id} at ${at}`,
        ).toEqual(types.length > 0 ? types : undefined);
        if (!engine) continue;
        const state = engine === "inactive" ? "inactive" : "active";
        expect(part.moduleStates?.[0].state, `${part.id} at ${at}`).toBe(state);
        engineStates.add(state);
      }
    }
    expect([...engineStates].sort()).toEqual(["active", "inactive"]);
  });
});
