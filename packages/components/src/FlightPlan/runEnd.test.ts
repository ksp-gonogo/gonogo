import { describe, expect, it } from "vitest";
import { runEndUt } from "./phases";

describe("runEndUt", () => {
  it("reaches the run's last moment when no step of the plan was met", () => {
    const run = {
      track: [{ t: 0 }, { t: 3600 }],
      samples: [{ t: 0 }, { t: 3600 }],
      resources: [{ t: 0 }, { t: 3599 }],
    };
    expect(runEndUt(run, 1000)).toBe(4600);
  });

  it("takes the latest of the resource samples, full samples and track", () => {
    expect(
      runEndUt({ track: [{ t: 10 }], samples: [], resources: [{ t: 90 }] }, 0),
    ).toBe(90);
  });

  it("has no end for a run holding nothing, or no run", () => {
    expect(runEndUt({ track: [], samples: [] }, 5)).toBeUndefined();
    expect(runEndUt(undefined, 5)).toBeUndefined();
  });
});
