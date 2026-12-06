import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { flyRun, predict } from "./predict";
import { simulate } from "./simulate";
import type { PredictionInput } from "./types";

/* A craft that climbs to about 8 km from a pad 75 m up and comes down under four parachutes, the mains set to open fully 1,000 m above the ground. */
const input: PredictionInput = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/offset-upper-stage.input.json", import.meta.url),
    "utf8",
  ),
);
const fly = (ground?: number) =>
  simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    ground,
  });

describe("a run that comes down on ground above sea level", () => {
  it("ends at the ground's height, sooner than it would at sea level", async () => {
    const sea = await fly();
    const high = await fly(1_869);
    expect(high.outcome.kind).toBe("impact");
    expect(high.track.at(-1)?.altitude).toBeGreaterThan(1_860);
    expect(high.track.at(-1)?.altitude).toBeLessThan(1_870);
    expect(sea.track.at(-1)?.altitude).toBeLessThan(1);
    /* It skips 1,869 m of fall at the 29 m/s of reefed parachutes, about a minute. */
    expect(sea.outcome.t - high.outcome.t).toBeGreaterThan(50);
    expect(sea.outcome.t - high.outcome.t).toBeLessThan(80);
  });

  it("climbs through that height on the way up without ending", async () => {
    const high = await fly(1_869);
    expect(input.launch.altitude).toBeLessThan(1_869);
    expect(high.apex.altitude).toBeGreaterThan(5_000);
  });

  it("opens its main parachutes 1,000 m above the ground, where at sea level they are still reefed", async () => {
    const speedAt = (run: Awaited<ReturnType<typeof fly>>, altitude: number) =>
      run.samples.find(
        (s) => s.t > run.apex.t && s.flight.altitudeAsl < altitude,
      )?.flight.surfaceSpeed ?? Number.NaN;
    expect(speedAt(await fly(1_869), 2_500)).toBeLessThan(8);
    expect(speedAt(await fly(), 2_500)).toBeGreaterThan(15);
  });
});

describe("a prediction given the ground under each run", () => {
  it("flies the same draws as without it, each run down to its own ground", async () => {
    const options = { batches: 1, runs: [0, 1, 2], asRunsEnd: true };
    const plain = await predict(input, options);
    const grounded = { ...input, ground: [500, 1_200, undefined] };
    const withGround = await predict(grounded, options);
    expect(withGround?.runs.map((r) => r.draws)).toEqual(
      plain?.runs.map((r) => r.draws),
    );
    const ends = withGround?.runs.map((r) => r.track.at(-1)?.altitude ?? -1);
    expect(ends?.[0]).toBeGreaterThan(490);
    expect(ends?.[1]).toBeGreaterThan(1_190);
    expect(ends?.[2]).toBeLessThan(1);
    const again = await flyRun(grounded, 1, options);
    expect(again?.outcome.t).toBe(withGround?.runs[1].outcome.t);
  });
});

describe("a run given no height above zero to come down on", () => {
  it("flies as it does with no ground given, so only the runs with one need flying again", async () => {
    const options = { batches: 1, asRunsEnd: true };
    const plain = await predict(input, options);
    const grounded = {
      ...input,
      ground: [0, 900, undefined, 0, 1_200, 0, 0, 0, 0],
    };
    const withGround = await predict(grounded, options);
    for (const n of [0, 2, 3, 5, 6, 7, 8]) {
      expect(withGround?.runs[n]).toEqual(plain?.runs[n]);
    }
    expect(withGround?.runs[1].outcome.t).toBeLessThan(
      plain?.runs[1].outcome.t ?? 0,
    );
  });

  it("is the same run when only the runs with a height are flown", async () => {
    const grounded = {
      ...input,
      ground: [0, 900, undefined, 0, 1_200, 0, 0, 0, 0],
    };
    const whole = await predict(grounded, { batches: 1, asRunsEnd: true });
    const some = await predict(grounded, {
      batches: 1,
      asRunsEnd: true,
      runs: [1, 4],
    });
    expect(some?.runs.map((r) => r.run)).toEqual([1, 4]);
    expect(some?.runs[0]).toEqual(whole?.runs[1]);
    expect(some?.runs[1]).toEqual(whole?.runs[4]);
  });
});
