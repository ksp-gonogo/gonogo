import type {
  PredictionConsequence,
  PredictionModel,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { LiveCraft } from "./liveCraft";
import { levelStoreOf, ModelRun, type ModelStep } from "./models";
import { munCraft } from "./test/fixtures";

const step = (t: number): ModelStep => ({
  t,
  body: "Kerbin",
  altitude: 100_000,
  attitude: [0, 0, 0, 1],
  steering: 0,
  onPad: false,
  clamped: false,
  landed: false,
  zeroG: true,
  breathable: false,
  felt: 0,
  burnAcceleration: 0,
  pushed: [0, 0, 0],
  lag: [0, 0, 0],
  rate: [0, 0, 0],
  mass: 10,
});

/** A level that holds for the whole flight and arrives after 1000 s. */
const building = (
  followedBy: Partial<PredictionConsequence>,
  stores?: PredictionModel["stores"],
): PredictionModel => ({
  id: "t",
  ...(stores ? { stores } : {}),
  conditions: [
    {
      id: "stress",
      resource: "_none",
      atOrAbove: -1,
      atOrBelow: 1e18,
      effects: [],
      followedBy: { afterSeconds: 1000, mark: "limit", ...followedBy },
    },
  ],
});

const flown = (model: PredictionModel, seconds: number) => {
  const run = new ModelRun(
    [model],
    munCraft().craft.parts,
    undefined,
    false,
    [],
    {},
    0,
  );
  const live = new LiveCraft(munCraft().craft);
  run.advance(live, step(0), 0);
  for (let t = 1; t <= seconds; t++) run.advance(live, step(t), 1);
  return live;
};

describe("the level of a consequence that builds", () => {
  it("is held in a store of its own, as a share of the arrival, where the consequence names none", () => {
    const live = flown(building({ startsAt: 0.25 }), 100);
    expect(live.capacityOf(levelStoreOf("stress"))).toBe(1);
    expect(live.amountOf(levelStoreOf("stress"))).toBeCloseTo(0.35, 6);
  });

  it("is held in the store the consequence names and in no other", () => {
    const live = flown(
      building({ startsAt: 0.25, store: "held" }, [
        { resource: "held", capacity: 200 },
      ]),
      100,
    );
    expect(live.amountOf("held")).toBeCloseTo(70, 6);
    expect(live.capacityOf(levelStoreOf("stress"))).toBe(0);
  });

  it("begins at the level the flight starts with, with or without a recovery", () => {
    for (const recovery of [{}, { recoversPerSecond: 0.01 }])
      expect(
        flown(building({ startsAt: 0.25, ...recovery }), 0).amountOf(
          levelStoreOf("stress"),
        ),
      ).toBeCloseTo(0.25, 9);
  });

  it("gives a consequence that only waits out its time no store", () => {
    expect(flown(building({}), 10).capacityOf(levelStoreOf("stress"))).toBe(0);
  });
});
