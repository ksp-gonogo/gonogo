import { describe, expect, it } from "vitest";
import type { TelemetryOverlay } from "./overlay-context";
import { planOf } from "./plan";

const overlay = (extra: Partial<TelemetryOverlay>): TelemetryOverlay =>
  ({
    mode: "planning",
    topics: [],
    client: undefined as never,
    store: undefined as never,
    ...extra,
  }) as TelemetryOverlay;

const place = (
  validAt: number,
  latitude: number,
  longitude: number,
  altitudeAsl: number,
) => ({
  validAt,
  payload: { latitude, longitude, altitudeAsl },
});

describe("the plan an overlay holds", () => {
  it("converts a run's samples once, however many times and for however many slots the plan is read", () => {
    const samples = [place(20, 1, 2, 30_000), place(10, 0, 1, 20_000)];
    const run = { weight: 1, landed: false, samples };
    const first = planOf(overlay({ runs: () => [run] }));
    const second = planOf(overlay({ runs: () => [run] }));
    expect(second.runs[0].samples).toBe(first.runs[0].samples);
    const heavier = planOf(overlay({ runs: () => [{ ...run, weight: 2 }] }));
    expect(heavier.runs[0].weight).toBe(2);
    expect(heavier.runs[0].samples).toBe(first.runs[0].samples);
  });

  it("states each run's track as time, latitude, longitude and height, in time order", () => {
    const plan = planOf(
      overlay({
        runs: () => [
          {
            weight: 0.5,
            landed: false,
            samples: [place(20, 1, 2, 30_000), place(10, 0, 1, 20_000)],
          },
        ],
      }),
    );
    expect(plan.runs).toEqual([
      {
        weight: 0.5,
        samples: [
          { ut: 10, latitude: 0, longitude: 1, altitude: 20_000 },
          { ut: 20, latitude: 1, longitude: 2, altitude: 30_000 },
        ],
      },
    ]);
  });

  it("gives each run its own devices, as the screen states them", () => {
    const devices = [
      {
        id: "device:7:Scanner:0",
        label: "Scanner",
        on: [{ fromUt: 100, toUt: 400 }],
        unknownFromUt: 900,
      },
    ];
    const plan = planOf(
      overlay({
        runs: () => [
          {
            weight: 0.5,
            landed: false,
            devices,
            samples: [place(10, 0, 1, 20_000), place(20, 1, 2, 30_000)],
          },
          {
            weight: 0.5,
            landed: false,
            samples: [place(10, 0, 1, 20_000), place(20, 1, 2, 30_000)],
          },
        ],
      }),
    );
    expect(plan.runs[0]?.devices).toEqual(devices);
    expect(plan.runs[1]?.devices).toBeUndefined();
  });

  it("gives each run its own steps, and none to a run whose steps are not stated", () => {
    const steps = [
      {
        id: "scan",
        kind: "scansat.scan.altimetry-low",
        fromUt: 100,
        toUt: 464,
      },
    ];
    const plan = planOf(
      overlay({
        runs: () => [
          {
            weight: 0.5,
            landed: false,
            steps,
            samples: [place(10, 0, 1, 20_000), place(20, 1, 2, 30_000)],
          },
          {
            weight: 0.5,
            landed: false,
            samples: [place(10, 0, 1, 20_000), place(20, 1, 2, 30_000)],
          },
        ],
      }),
    );
    expect(plan.runs[0]?.steps).toEqual(steps);
    expect(plan.runs[1]?.steps).toBeUndefined();
  });

  it("keeps an empty list of steps, which says the run meets none and is not the same as not stated", () => {
    const plan = planOf(
      overlay({
        runs: () => [
          {
            weight: 1,
            landed: false,
            steps: [],
            samples: [place(10, 0, 1, 20_000), place(20, 1, 2, 30_000)],
          },
        ],
      }),
    );
    expect(plan.runs[0]?.steps).toEqual([]);
  });

  it("leaves out a sample with no place or no height, and a run left with fewer than two samples or no weight", () => {
    const plan = planOf(
      overlay({
        runs: () => [
          {
            weight: 1,
            landed: false,
            samples: [
              place(1, 0, 0, 10),
              { validAt: 2, payload: { latitude: 0 } },
              place(3, 0, 1, 10),
            ],
          },
          { weight: 1, landed: false, samples: [place(1, 0, 0, 10)] },
          {
            weight: 0,
            landed: false,
            samples: [place(1, 0, 0, 10), place(2, 0, 1, 10)],
          },
        ],
      }),
    );
    expect(plan.runs).toHaveLength(1);
    expect(plan.runs[0]?.samples.map((s) => s.ut)).toEqual([1, 3]);
  });

  it("has no runs where the overlay holds none", () => {
    expect(planOf(overlay({})).runs).toEqual([]);
  });
});

describe("where the star is overhead between the stated points", () => {
  const sun = overlay({
    subsolar: [
      { ut: 0, latitude: 0, longitude: 170 },
      { ut: 60, latitude: 2, longitude: -170 },
    ],
  });

  it("interpolates, going the short way round over the date line", () => {
    const at = planOf(sun).subsolarAt(30);
    expect(at?.latitude).toBeCloseTo(1);
    expect(Math.abs(at?.longitude ?? 0)).toBeCloseTo(180, 5);
  });

  it("is a stated point at that point", () => {
    expect(planOf(sun).subsolarAt(0)).toEqual({ latitude: 0, longitude: 170 });
  });

  it("is not known outside the span the points cover, or with none stated", () => {
    expect(planOf(sun).subsolarAt(-1)).toBeUndefined();
    expect(planOf(sun).subsolarAt(61)).toBeUndefined();
    expect(planOf(overlay({})).subsolarAt(0)).toBeUndefined();
  });
});
