import { describe, expect, it } from "vitest";
import { changedSince } from "./flownAgainst";

const flown = {
  craft: "a",
  stage: 3,
  throttle: 0.5,
  pending: [{ id: "1", predictedArrivalUt: 50_000 }],
  models: [
    {
      id: "supplies",
      face: 2.5,
      ignitions: 20,
      label: "Food",
      on: true,
      events: [{ id: "storm", atUt: 80_000_000.5 }],
      rates: [0.25, 0.75],
    },
  ],
};

const withModel = (over: Record<string, unknown>) => ({
  ...flown,
  models: [{ ...flown.models[0], ...over }],
});

const changed = (now: Record<string, unknown>) =>
  changedSince(flown, now, ["models"], 0.05);

describe("what changed since a run was flown", () => {
  it("is nothing for the same data", () => {
    expect(changed(JSON.parse(JSON.stringify(flown)))).toEqual([]);
  });

  it("names a figure outside the measured fields that moved at all", () => {
    expect(changed({ ...flown, throttle: 0.5000001 })).toEqual(["throttle"]);
    expect(
      changed({
        ...flown,
        pending: [{ id: "1", predictedArrivalUt: 50_000.25 }],
      }),
    ).toEqual(["pending.1.predictedArrivalUt"]);
  });

  it("passes over a measured figure within its share and names one past it, by the model's id", () => {
    expect(changed(withModel({ face: 2.6 }))).toEqual([]);
    expect(changed(withModel({ face: 2.7 }))).toEqual(["models.supplies.face"]);
    expect(changed(withModel({ rates: [0.25, 0.8] }))).toEqual([
      "models.supplies.rates.1",
    ]);
  });

  it("names a measured count that moved by one however large it is", () => {
    expect(changed(withModel({ ignitions: 19 }))).toEqual([
      "models.supplies.ignitions",
    ]);
  });

  it("holds a measured game time to a second", () => {
    const at = (atUt: number) =>
      changed(withModel({ events: [{ id: "storm", atUt }] }));
    expect(at(80_000_001.25)).toEqual([]);
    expect(at(80_000_002.25)).toEqual(["models.supplies.events.storm.atUt"]);
  });

  it("names a measured name, a switch, a field that came or went and a list that changed length", () => {
    expect(changed(withModel({ label: "Water" }))).toEqual([
      "models.supplies.label",
    ]);
    expect(changed(withModel({ on: false }))).toEqual(["models.supplies.on"]);
    expect(changed(withModel({ added: 1.5 }))).toEqual([
      "models.supplies.added",
    ]);
    expect(changed(withModel({ rates: [0.25] }))).toEqual([
      "models.supplies.rates",
    ]);
    expect(changed({ ...flown, models: [] })).toEqual(["models"]);
  });
});
