import type { PredictionRun } from "@ksp-gonogo/prediction";
import { renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

const centre = vi.fn();
let prediction: { runs: PredictionRun[]; centre: number } | undefined;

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
  }) as unknown as PredictionRun;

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
});
