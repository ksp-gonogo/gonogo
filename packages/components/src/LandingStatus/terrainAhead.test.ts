import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { terrainAheadOf } from "./terrainAhead";

const metres = (figures: number[]) => figures.map((m) => value("m", m));

const AT_SAMPLE = {
  trackDistances: metres([-500, 100, 1000, 2000]),
  trackElevations: metres([2400, 2510, 2600, 2750]),
  altitudeAsl: value("m", 4000),
  altitudeTerrain: value("m", 1500),
  secondsSinceTrack: 2,
};

describe("terrainAheadOf", () => {
  it("gives each sample as a height above the terrain beneath the craft, with the strip's age", () => {
    expect(terrainAheadOf(AT_SAMPLE)).toEqual({
      distances: [-500, 100, 1000, 2000],
      rises: [-100, 10, 100, 250],
      age: 2,
    });
  });

  it("gives nothing without a strip, a height or the strip's age", () => {
    expect(
      terrainAheadOf({ ...AT_SAMPLE, trackDistances: null }),
    ).toBeUndefined();
    expect(
      terrainAheadOf({ ...AT_SAMPLE, altitudeTerrain: undefined }),
    ).toBeUndefined();
    expect(
      terrainAheadOf({ ...AT_SAMPLE, secondsSinceTrack: undefined }),
    ).toBeUndefined();
  });

  it("gives nothing for a strip sampled after the flight sample", () => {
    expect(
      terrainAheadOf({ ...AT_SAMPLE, secondsSinceTrack: -1 }),
    ).toBeUndefined();
  });

  it("gives nothing when the two halves of the strip disagree in length", () => {
    expect(
      terrainAheadOf({ ...AT_SAMPLE, trackDistances: metres([100, 1000]) }),
    ).toBeUndefined();
  });
});
