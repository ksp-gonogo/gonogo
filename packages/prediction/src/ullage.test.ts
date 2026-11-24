import type { PredictionThrottleResponse } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { dot, length, normalize } from "./math";
import { SHIPPED_ULLAGE as SHIPPED } from "./test/ullageSettings";
import {
  advanceTrack,
  freeFallPerturbation,
  motionAlong,
  nextThrottle,
  relightFailChance,
  settledTrack,
  stability,
  type UllageMotion,
} from "./ullage";

const KERBIN_MU = 3.5316e12;

/**
 * An engine of a craft coasting after a three-second burn, every three seconds
 * from cutoff, as the game logged it: seconds, the acceleration along the
 * engine's axis and across it in m/s², the craft's turn in rad/s, and the
 * game's own bounds (height min and max, radial min and max) and stability.
 */
const COAST: number[][] = [
  [0, 20.17356, 0.10839, 0.01979, 0.9, 1.0, 0.0, 1.0, 1.0],
  [3, 0.00448, 0.00034, 0.01979, 0.772, 0.982, 0.0, 1.0, 1.0],
  [6, 0.00444, 0.00065, 0.01979, 0.648, 0.964, 0.0, 1.0, 1.0],
  [9, 0.00438, 0.00096, 0.01979, 0.542, 0.948, 0.0, 1.0, 1.0],
  [12, 0.0043, 0.00127, 0.01979, 0.452, 0.935, 0.0, 1.0, 1.0],
  [15, 0.0042, 0.00156, 0.01979, 0.44, 0.924, 0.0, 1.0, 1.0],
  [18, 0.00408, 0.00185, 0.01979, 0.431, 0.914, 0.0, 1.0, 1.0],
  [21, 0.00394, 0.00213, 0.01979, 0.422, 0.904, 0.0, 1.0, 1.0],
  [24, 0.00378, 0.0024, 0.01979, 0.414, 0.896, 0.0, 1.0, 1.0],
  [27, 0.0036, 0.00266, 0.01979, 0.407, 0.888, 0.0, 1.0, 1.0],
  [30, 0.00341, 0.0029, 0.01979, 0.4, 0.881, 0.0, 1.0, 1.0],
];

describe("the propellant of a coasting engine", () => {
  it("moves through a coast as the game's own bounds did, turn included", () => {
    let track = settledTrack();
    for (let i = 1; i < COAST.length; i++) {
      const [, a0, c0] = COAST[i - 1];
      const [seconds, a1, c1, turn, hMin, hMax, rMin, rMax, stable] = COAST[i];
      const motion: UllageMotion = {
        along: i === 1 ? a1 : (a0 + a1) / 2,
        across: i === 1 ? c1 : (c0 + c1) / 2,
        turn,
        roll: 0,
      };
      track = advanceTrack(track, 3, motion, SHIPPED, true);
      expect(track.bounds.heightMin, `height min at ${seconds} s`).toBeCloseTo(
        hMin,
        1,
      );
      expect(track.bounds.heightMax, `height max at ${seconds} s`).toBeCloseTo(
        hMax,
        1,
      );
      expect(track.bounds.radialMin).toBeCloseTo(rMin, 1);
      expect(track.bounds.radialMax).toBeCloseTo(rMax, 1);
      expect(stability(track.bounds, 1)).toBeCloseTo(stable, 1);
    }
    const last = COAST[COAST.length - 1];
    expect(Math.abs(track.bounds.heightMin - last[4])).toBeLessThan(0.01);
    expect(Math.abs(track.bounds.heightMax - last[5])).toBeLessThan(0.01);
  });

  it("holds the propellant stable through the same coast only because the craft turns", () => {
    const run = (turn: number) => {
      let track = settledTrack();
      for (const [, along, across] of COAST.slice(1))
        track = advanceTrack(
          track,
          3,
          { along, across, turn, roll: 0 },
          SHIPPED,
          true,
        );
      return stability(track.bounds, 1);
    };
    expect(run(0.01979)).toBe(1);
    expect(run(0)).toBeLessThan(1);
  });

  it("lets a coast with nothing acting unsettle the propellant, and a venting tank hold it", () => {
    const still: UllageMotion = { along: 0, across: 0, turn: 0, roll: 0 };
    const drifting = advanceTrack(settledTrack(), 60, still, SHIPPED, true);
    const held = advanceTrack(settledTrack(), 60, still, SHIPPED, false);
    expect(stability(drifting.bounds, 1)).toBeLessThan(0.5);
    expect(held.bounds).toEqual(settledTrack().bounds);
  });

  it("reads the tank's fill at a light: the same unsettled propellant fails more in a part-empty tank", () => {
    const unsettled = advanceTrack(
      settledTrack(),
      30,
      { along: 0, across: 0, turn: 0, roll: 0 },
      SHIPPED,
      true,
    ).bounds;
    const full = relightFailChance(unsettled, 5, SHIPPED, 1);
    const half = relightFailChance(unsettled, 5, SHIPPED, 0.5);
    expect(half).not.toBeCloseTo(full, 3);
  });
});

describe("the acceleration the game reports in free fall", () => {
  const circular = (altitude: number) => {
    const r = 600_000 + altitude;
    const speed = Math.sqrt(KERBIN_MU / r);
    return freeFallPerturbation([r, 0, 0], [0, speed, 0], KERBIN_MU);
  };

  it("is the lag of the twenty-frame mean on gravity, along the velocity, at the size the game logged at 100 km and at 250 km", () => {
    const low = circular(100_000);
    expect(length(low)).toBeCloseTo(0.004394, 5);
    expect(normalize(low)[1]).toBeCloseTo(1, 6);
    expect(length(circular(250_000))).toBeCloseTo(0.002227, 5);
  });

  it("points against the radial speed of an eccentric orbit as well as along the velocity", () => {
    const r = 700_000;
    const a = freeFallPerturbation([r, 0, 0], [300, 2200, 0], KERBIN_MU);
    expect(dot(a, [1, 0, 0])).toBeLessThan(0);
  });
});

describe("the throttle of an engine lighting", () => {
  const terrier: PredictionThrottleResponse = {
    responseRate: 3.2182238,
    igniteLevelMultiplier: 1,
    startupMultiplier: 1,
    startedMultiplier: 1,
    clamp: 0.005,
    pressureFedStartupMultiplier: 5,
    pressureFed: false,
    instant: false,
  };

  it("opens frame by frame as the game's own throttle did, from the engine's figures", () => {
    /* The game's current throttle, every third frame from the second after the throttle was asked for. */
    const logged = [
      7.27536244e-5, 2.69670039e-4, 6.64211344e-4, 1.45471364e-3, 3.03856237e-3,
      6.21195883e-3, 1.25701698e-2, 0.818227649, 0.989506602, 1,
    ];
    let throttle = 0;
    for (let i = 0; i < 2; i++)
      throttle = nextThrottle(throttle, terrier, 0.02);
    logged.forEach((expected) => {
      expect(throttle).toBeCloseTo(expected, 6);
      for (let i = 0; i < 3; i++)
        throttle = nextThrottle(throttle, terrier, 0.02);
    });
  });

  it("opens at once for an engine whose throttle is instant", () => {
    expect(nextThrottle(0, { ...terrier, instant: true }, 0.02)).toBe(1);
  });

  it("fails a relight the thrust is slow to settle against that a full thrust settles", () => {
    const unsettled = advanceTrack(
      settledTrack(),
      30,
      { along: 0, across: 0, turn: 0, roll: 0 },
      SHIPPED,
      true,
    ).bounds;
    const instant = relightFailChance(unsettled, 20, SHIPPED, 1);
    const building = relightFailChance(unsettled, 20, SHIPPED, 1, terrier);
    expect(building).toBeGreaterThan(instant);
  });
});

describe("a craft's motion in its engine's frame", () => {
  it("splits the acceleration and the turn into the parts along the axis and across it", () => {
    const motion = motionAlong([0, 1, 0], [3, 4, 0], [0, 0.5, 1.2]);
    expect(motion).toEqual({ along: 4, across: 3, turn: 1.2, roll: 0.5 });
  });
});
