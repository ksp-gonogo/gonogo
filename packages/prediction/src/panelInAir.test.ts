import type { PredictionModel, PredictionPanel } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { LiveCraft } from "./liveCraft";
import type { Vec3 } from "./math";
import { ModelRun, type ModelStep } from "./models";
import type { CraftPart, PredictionCraft } from "./types";

const RATING = 1.64;
const STAR_DISTANCE = 13_599_840_256;
const STAR_RADIUS = 261_600_000;
/** The way the panel faces and the star stands, in the run's axes. */
const TO_STAR: Vec3 = [0, 0, -1];
const KERBIN = { bodyRadius: 600_000, atmosphereDepth: 70_000 };
const SEA_LEVEL = 1.225;

const root: CraftPart = {
  id: "root",
  parentId: null,
  name: "root",
  title: "root",
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  dryMass: 1,
  size: [1, 1, 1],
  stage: -1,
  resources: [
    { name: "ElectricCharge", amount: 0, maxAmount: 1e9, density: 0 },
  ],
  angularDrag: 0,
  stackAttachments: [],
};

/** A fixed panel facing the star, rated at the star's distance, so only the air can cost it output. */
const rated: PredictionPanel = {
  shape: "flat",
  tracking: false,
  normal: [0, 0, 1],
  ratedDistance: STAR_DISTANCE - STAR_RADIUS,
};

/** Units a second the panel makes at a step with the star along `TO_STAR`. */
function made(panel: PredictionPanel, at: Partial<ModelStep>): number {
  const model: PredictionModel = {
    id: "test.panels",
    resources: [
      {
        partId: root.id,
        resource: "ElectricCharge",
        perSecond: RATING,
        when: { kind: "sunlit" },
        panel,
      },
    ],
  };
  const run = new ModelRun([model], [root], undefined, true);
  const craft: PredictionCraft = {
    name: "test",
    rootPartId: root.id,
    parts: [root],
    aerodynamics: "stock",
  };
  run.advance(
    new LiveCraft(craft),
    {
      t: 0,
      body: "Kerbin",
      altitude: 0,
      attitude: [0, 0, 0, 1],
      steering: 0,
      onPad: false,
      landed: true,
      zeroG: false,
      breathable: true,
      clamped: false,
      felt: 0,
      burnAcceleration: 0,
      pushed: [0, 0, 0],
      lag: [0, 0, 0],
      rate: [0, 0, 0],
      mass: 10,
      star: {
        direction: TO_STAR,
        distance: STAR_DISTANCE,
        radius: STAR_RADIUS,
        shadowed: false,
        light: 1,
      },
      ...KERBIN,
      ...at,
    },
    0,
  );
  return run.series[0].parts[root.id]?.ElectricCharge ?? 0;
}

describe("a solar panel under a body's air", () => {
  it("loses 15 % of its output at Kerbin's sea level with the star overhead", () => {
    const got = made(rated, { up: TO_STAR, density: SEA_LEVEL });
    expect(got).toBeCloseTo(RATING * 0.85, 6);
  });

  it("loses most of it with the star on the horizon, where its light crosses 15 times the air", () => {
    const got = made(rated, { up: [1, 0, 0], density: SEA_LEVEL });
    const reach = (KERBIN.bodyRadius / KERBIN.atmosphereDepth) * Math.log(1e6);
    const airMass = Math.sqrt(2 * reach + 1);
    expect(airMass).toBeCloseTo(15.42, 2);
    expect(got).toBeCloseTo((RATING * 0.85) / (0.85 + 0.15 * airMass), 6);
  });

  it("loses less in thinner air and nothing above it", () => {
    const thin = made(rated, { up: TO_STAR, density: SEA_LEVEL / 10 });
    expect(thin).toBeCloseTo((RATING * 0.85) / (0.85 + 0.015), 6);
    expect(made(rated, { up: TO_STAR, density: 0 })).toBeCloseTo(RATING, 9);
    expect(made(rated, { up: TO_STAR })).toBeCloseTo(RATING, 9);
  });

  it("is not dimmed where its output follows its own curve of distance, which the game reads without the air", () => {
    const { ratedDistance: _, ...plain } = rated;
    const curved: PredictionPanel = {
      ...plain,
      distanceCurve: [
        { x: 0, y: 1 },
        { x: STAR_DISTANCE * 2, y: 1 },
      ],
    };
    expect(made(curved, { up: TO_STAR, density: SEA_LEVEL })).toBeCloseTo(
      RATING,
      9,
    );
  });
});
