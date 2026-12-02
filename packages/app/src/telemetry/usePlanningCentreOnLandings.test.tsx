import type { PredictionRun } from "@ksp-gonogo/prediction";
import { renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

const centre = vi.fn();
let prediction:
  | { runs: PredictionRun[]; centre: number; planned?: number }
  | undefined;

vi.mock("@ksp-gonogo/core", () => ({
  setPlanningCentre: (run: number) => centre(run),
  usePlanningRun: () =>
    prediction ? { status: "ready", prediction } : { status: "idle" },
}));

import { usePlanningCentreOnLandings } from "./usePlanningCentreOnLandings";

const run = (
  n: number,
  outcome: { kind: string; body?: string },
  lat: number,
  lon: number,
): PredictionRun =>
  ({
    run: n,
    weight: 1,
    outcome,
    track: [{ latitude: lat, longitude: lon }],
    steps: [],
    refused: undefined,
  }) as never;

describe("usePlanningCentreOnLandings", () => {
  beforeEach(() => centre.mockClear());

  it("stays on a main run that does not come down when dispersed runs do", () => {
    prediction = {
      centre: 0,
      runs: [
        run(0, { kind: "orbit" }, 0, 0),
        run(1, { kind: "impact" }, 10, 10),
        run(2, { kind: "impact" }, 10.1, 10.1),
      ],
    };
    renderHook(() => usePlanningCentreOnLandings());
    expect(centre).toHaveBeenLastCalledWith(0);
  });

  it("centres on a landing run when the main run comes down", () => {
    prediction = {
      centre: 0,
      runs: [
        run(0, { kind: "impact" }, 10, 10),
        run(1, { kind: "impact" }, 10.1, 10.1),
        run(2, { kind: "impact" }, 10.2, 10.2),
      ],
    };
    renderHook(() => usePlanningCentreOnLandings());
    expect(centre).toHaveBeenCalledTimes(1);
    expect(centre.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
  });

  it("looks again only as another batch of runs is in, while the prediction forms", () => {
    const landed = (count: number) => ({
      centre: 0,
      planned: 25,
      /* The main run is not one of the drawn runs, so it carries no weight. */
      runs: Array.from({ length: count + 1 }, (_, n) => ({
        ...run(n, { kind: "impact" }, 10 + n / 100, 10),
        weight: n === 0 ? 0 : 1,
      })),
    });
    prediction = landed(7);
    const view = renderHook(() => usePlanningCentreOnLandings());
    expect(centre).not.toHaveBeenCalled();

    prediction = landed(8);
    view.rerender();
    expect(centre).toHaveBeenCalledTimes(1);

    prediction = landed(15);
    view.rerender();
    expect(centre).toHaveBeenCalledTimes(1);

    prediction = landed(24);
    view.rerender();
    expect(centre).toHaveBeenCalledTimes(2);
  });
});
