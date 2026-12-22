import { describe, expect, it } from "vitest";
import { centreRun, runEndUt } from "./phases";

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

describe("centreRun", () => {
  it("reads the run of the centre's number where runs are missing before it", () => {
    const runs = [{ run: 0 }, { run: 1 }, { run: 25 }, { run: 26 }];
    expect(centreRun(runs, 25)).toBe(runs[2]);
    expect(centreRun(runs, 2)).toBe(runs[0]);
    expect(centreRun([], 0)).toBeUndefined();
  });
});
