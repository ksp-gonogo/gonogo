import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { LiveCraft } from "./liveCraft";
import { ModelRun, type ModelStep } from "./models";
import { munCraft } from "./test/fixtures";

const PROBE = "236635546";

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

/** A crew that drinks 0.01 Water a second as one drink every 100 s, making as much WasteWater, and a recycler that turns 0.05 WasteWater a second back to Water for 1 charge a second. */
const crew = (every: {
  seconds: number;
  lastUt?: number;
}): PredictionModel => ({
  id: "t",
  stores: [
    { resource: "Water", capacity: 100, amount: 50 },
    { resource: "WasteWater", capacity: 100, amount: 0 },
  ],
  processes: [
    {
      partId: PROBE,
      inputs: { Water: 0.01 },
      outputs: { WasteWater: 0.01 },
      dumps: ["WasteWater"],
      every,
    },
    {
      partId: PROBE,
      inputs: { WasteWater: 0.05, ElectricCharge: 1 },
      outputs: { Water: 0.05 },
    },
  ],
});

const started = (model: PredictionModel, startUt = 0) => {
  const run = new ModelRun(
    [model],
    munCraft().craft.parts,
    undefined,
    false,
    [],
    {},
    startUt,
  );
  const live = new LiveCraft(munCraft().craft);
  run.advance(live, step(0), 0);
  return { run, live };
};

/** Carries the run on in steps of `dt` to run second `to`, giving the charge held after each step. */
const carried = (
  { run, live }: ReturnType<typeof started>,
  from: number,
  to: number,
  dt: number,
) => {
  const charge: number[] = [];
  for (let t = from + dt; t <= to + 1e-9; t += dt) {
    run.advance(live, step(t), dt);
    charge.push(live.amountOf("ElectricCharge"));
  }
  return charge;
};

describe("a recipe that runs once every so often", () => {
  it("draws nothing before its first run, and at the run what its rates give over the whole interval", () => {
    const flight = started(crew({ seconds: 100 }));
    carried(flight, 0, 90, 10);
    expect(flight.live.amountOf("Water")).toBe(50);
    expect(flight.live.amountOf("WasteWater")).toBe(0);
    carried(flight, 90, 100, 10);
    /* One drink is 1 Water. The recycler has had the step the drink fell in to turn 0.5 of it back. */
    expect(flight.live.amountOf("Water")).toBeCloseTo(49.5, 9);
    expect(flight.live.amountOf("WasteWater")).toBeCloseTo(0.5, 9);
  });

  it("leaves a recipe that draws on what it makes idle between runs", () => {
    const flight = started(crew({ seconds: 100 }));
    const before = flight.live.amountOf("ElectricCharge");
    const charge = carried(flight, 0, 200, 10);
    /* The recycler works through each drink in 20 s and then stops until the next. */
    expect(before - charge[8]).toBe(0);
    expect(charge[8] - charge[9]).toBeCloseTo(10, 9);
    expect(charge[9] - charge[10]).toBeCloseTo(10, 9);
    expect(charge[10] - charge[18]).toBeCloseTo(0, 9);
    expect(charge[18] - charge[19]).toBeCloseTo(10, 9);
  });

  it("counts its runs from the game time of the last one before the flight", () => {
    const flight = started(crew({ seconds: 100, lastUt: 930 }), 1000);
    carried(flight, 0, 20, 10);
    expect(flight.live.amountOf("Water")).toBe(50);
    carried(flight, 20, 30, 10);
    expect(flight.live.amountOf("Water")).toBeCloseTo(49.5, 9);
  });

  it("takes every run that falls in a long step, across that step", () => {
    const flight = started(crew({ seconds: 100 }));
    carried(flight, 0, 1000, 1000);
    /* Ten drinks, each of which the recycler has time to turn back whole. */
    expect(flight.live.amountOf("Water")).toBeCloseTo(50, 9);
    expect(flight.live.amountOf("WasteWater")).toBeCloseTo(0, 9);
    expect(
      new LiveCraft(munCraft().craft).amountOf("ElectricCharge") -
        flight.live.amountOf("ElectricCharge"),
    ).toBeCloseTo(200, 6);
  });

  it("draws the same in all whatever the steps it is carried on in", () => {
    const fine = started(crew({ seconds: 100, lastUt: -37 }));
    const coarse = started(crew({ seconds: 100, lastUt: -37 }));
    carried(fine, 0, 2100, 7);
    carried(coarse, 0, 2100, 300);
    expect(coarse.live.amountOf("Water")).toBeCloseTo(
      fine.live.amountOf("Water"),
      9,
    );
  });

  it("does not have a store it draws from empty before its next run", () => {
    const model = crew({ seconds: 100 });
    const flight = started({
      ...model,
      stores: [{ resource: "Water", capacity: 100, amount: 0.001 }],
      processes: model.processes?.slice(0, 1),
    });
    carried(flight, 0, 10, 10);
    /* At 0.01 a second the store would be gone in a tenth of a second, and nothing draws on it until the drink at 100 s. */
    expect(flight.run.untilNextCondition(flight.live, step(10))).toBeCloseTo(
      90,
      9,
    );
  });

  it("empties a store at the run that takes the last of it, not at some later one", () => {
    /* A crew that drinks 0.03359375 every 5400 s has 0.7 for 20 drinks and part of a 21st. */
    const every = 5_400;
    const drink = 0.03359375;
    const { run, live } = started({
      id: "t",
      stores: [{ resource: "Water", capacity: 1, amount: 0.7 }],
      processes: [
        {
          partId: PROBE,
          inputs: { Water: drink / every },
          outputs: { WasteWater: drink / every },
          dumps: ["WasteWater"],
          every: { seconds: every },
        },
      ],
      conditions: [
        {
          id: "out",
          resource: "Water",
          atOrBelow: 0,
          effects: [],
          mark: "Water out",
        },
      ],
    });
    let t = 0;
    for (let hops = 0; hops < 100 && run.events.length === 0; hops++) {
      const hop = Math.max(run.untilNextCondition(live, step(t)), 1e-3);
      expect(Number.isFinite(hop)).toBe(true);
      t += hop;
      run.advance(live, step(t), hop, true);
    }
    expect(run.events.map((e) => e.text)).toEqual(["Water out"]);
    expect(run.events[0].t).toBeCloseTo(21 * every, 1);
  });
});
