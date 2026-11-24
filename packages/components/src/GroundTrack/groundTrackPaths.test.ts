import { describe, expect, it } from "vitest";
import { groundPointsOf, refusedTrack } from "./groundTrackPaths";

const turned = (degrees: number) => {
  const half = (degrees * Math.PI) / 360;
  return [0, 0, Math.sin(half), Math.cos(half)] as const;
};

describe("groundPointsOf", () => {
  it("places a craft on the pad where the game has it, from the provider's turning of Kerbin", () => {
    // A craft on the launch pad, read from the game with an integrating provider elected, game time 38.88 s.
    const state = {
      ut: 38.88,
      pos: [-166325.5749924622, 576556.6037062989, -1018.069280665658] as [
        number,
        number,
        number,
      ],
      vel: [0, 0, 0] as [number, number, number],
    };
    const turn = {
      ...state,
      orientation: [0, 0, -0.9999839196162713, 0.005671023618280315] as const,
    };

    const [pad] = groundPointsOf([state], [turn], 600_000) ?? [];

    expect(pad.lat).toBeCloseTo(-0.0972073, 3);
    expect(pad.lon).toBeCloseTo(-74.5576806, 3);
    expect(pad.alt).toBeCloseTo(69.0, 0);
  });

  it("reads a body turned a quarter east as having carried the prime meridian off the +X axis", () => {
    const state = {
      ut: 0,
      pos: [700_000, 0, 0] as [number, number, number],
      vel: [0, 0, 0] as [number, number, number],
    };

    const [point] =
      groundPointsOf(
        [state],
        [{ ...state, orientation: turned(90) }],
        600_000,
      ) ?? [];

    expect(point.lat).toBeCloseTo(0, 9);
    expect(point.lon).toBeCloseTo(-90, 9);
    expect(point.alt).toBeCloseTo(100_000, 6);
  });

  it("gives no track when the provider does not say how the body turns at any instant", () => {
    const state = {
      ut: 0,
      pos: [700_000, 0, 0] as [number, number, number],
      vel: [0, 0, 0] as [number, number, number],
    };

    expect(
      groundPointsOf(
        [state, { ...state, ut: 10 }],
        [
          { ...state, orientation: turned(0) },
          { ...state, ut: 10, orientation: null },
        ],
        600_000,
      ),
    ).toBeNull();
  });
});

describe("refusedTrack", () => {
  it("carries the provider's own words and whether waiting will answer", () => {
    expect(refusedTrack("The provider is still catching up.", true)).toEqual({
      reason: "model-inapplicable",
      resolvesByWaiting: true,
      note: "The provider is still catching up.",
    });
  });
});
