import type { PredictionFactor, PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { LiveCraft } from "./liveCraft";
import { ModelRun, type ModelStep } from "./models";
import { munCraft } from "./test/fixtures";

const PROBE = "236635546";

const step = (t: number, linkRate?: number | null): ModelStep => ({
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
  ...(linkRate === undefined ? {} : { linkRate }),
});

/** A level that holds for the whole flight and arrives after 1000 s at a multiple of 1, held in a store so the share built can be read. */
const building = (scaledBy: PredictionFactor[]): PredictionModel => ({
  id: "t",
  stores: [{ resource: "level", capacity: 1 }],
  conditions: [
    {
      id: "stress",
      resource: "_none",
      atOrAbove: -1,
      atOrBelow: 1e18,
      effects: [],
      followedBy: {
        afterSeconds: 1000,
        scaledBy,
        store: "level",
        mark: "limit",
      },
    },
  ],
});

/** Twice as fast in contact, half as fast out of it. */
const byContact = (
  whileContactNotKnown?: "in-contact" | "no-contact",
): PredictionFactor[] => [
  { kind: "zero-g", valueWhere: 2, inContact: true, whileContactNotKnown },
  { kind: "zero-g", valueWhere: 0.5, inContact: false, whileContactNotKnown },
];

const flown = (model: PredictionModel, linkRate?: number | null) => {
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
  run.advance(live, step(0, linkRate), 0);
  for (let t = 1; t <= 100; t++) run.advance(live, step(t, linkRate), 1);
  return { run, live };
};

describe("a factor that applies only in contact, or only out of it", () => {
  it("multiplies while the route home is as it names, and by 1 while it is not", () => {
    expect(
      flown(building(byContact()), 0.5).live.amountOf("level"),
    ).toBeCloseTo(0.2, 6);
    expect(flown(building(byContact()), 0).live.amountOf("level")).toBeCloseTo(
      0.05,
      6,
    );
  });

  it("leaves what it scales not known while the route home is not known", () => {
    for (const rate of [null, undefined]) {
      const { run } = flown(building(byContact()), rate);
      expect(run.unknownConsequences()).toEqual(["stress"]);
    }
    expect(flown(building(byContact()), 0.5).run.unknownConsequences()).toEqual(
      [],
    );
  });

  it("takes the route as the factor says while it is not known", () => {
    const sure = flown(building(byContact("in-contact")), null);
    expect(sure.run.unknownConsequences()).toEqual([]);
    expect(sure.live.amountOf("level")).toBeCloseTo(0.2, 6);
    expect(
      flown(building(byContact("no-contact"))).live.amountOf("level"),
    ).toBeCloseTo(0.05, 6);
    /* A route that is known is taken as it is, whatever the factor says for one that is not. */
    expect(
      flown(building(byContact("no-contact")), 0.5).live.amountOf("level"),
    ).toBeCloseTo(0.2, 6);
  });

  it("holds a recipe under it to the same, and leaves what the recipe draws not known while the route is not", () => {
    const drawing = (
      whileContactNotKnown?: "in-contact" | "no-contact",
    ): PredictionModel => ({
      id: "t",
      stores: [{ resource: "Snacks", capacity: 1000, amount: 1000 }],
      processes: [
        {
          partId: PROBE,
          inputs: { Snacks: 1 },
          outputs: {},
          factors: [
            {
              kind: "zero-g",
              valueWhere: 3,
              inContact: true,
              whileContactNotKnown,
            },
          ],
        },
      ],
    });
    expect(flown(drawing(), 0.5).live.amountOf("Snacks")).toBeCloseTo(700, 6);
    expect(flown(drawing(), 0).live.amountOf("Snacks")).toBeCloseTo(900, 6);
    expect(flown(drawing("in-contact")).live.amountOf("Snacks")).toBeCloseTo(
      700,
      6,
    );
    expect(
      flown(drawing())
        .run.unknown()
        .map((u) => u.resource),
    ).toEqual(["Snacks"]);
    expect(flown(drawing(), 0.5).run.unknown()).toEqual([]);
  });
});
