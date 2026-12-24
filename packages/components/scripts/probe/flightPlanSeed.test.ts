import { afterEach, describe, expect, it } from "vitest";
import {
  readFlightPlanSet,
  resetPlanStoreCache,
} from "../../src/FlightPlan/planStore";
import { seedFlightPlan } from "./flightPlanSeed";

describe("seedFlightPlan", () => {
  afterEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("saves a scene's plan and applies it to the scene's craft", () => {
    seedFlightPlan({
      _flightPlan: {
        save: "Apollo",
        craft: "v1",
        plan: {
          id: "scene",
          name: "Scene",
          reserve: 0.1,
          steps: [
            {
              id: "s1",
              kind: "launch",
              inputs: { heading: { magnitude: 90, unit: "°" } },
            },
          ],
        },
      },
    });
    const set = readFlightPlanSet();
    expect(set.applied["Apollo/v1"]).toBe("scene");
    expect(set.plans[0]?.save).toBe("Apollo");
    expect(String(set.plans[0]?.steps[0]?.inputs.heading)).toContain("90");
  });

  it("leaves the plans alone for a scene with none", () => {
    seedFlightPlan({});
    expect(readFlightPlanSet().plans).toEqual([]);
  });
});
