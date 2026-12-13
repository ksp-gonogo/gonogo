import { describe, expect, it } from "vitest";
import {
  drawnRuns,
  groundPointsOf,
  refusedTrack,
  splitAtAntimeridian,
  splitAtSeam,
} from "./groundTrackPaths";
import { runLineOpacity } from "./runDensity";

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

describe("splitAtAntimeridian", () => {
  it("draws a path that crosses plus and minus 180 as two pieces, none spanning the map", () => {
    const pieces = splitAtAntimeridian([
      { lon: 170, lat: 0 },
      { lon: 179, lat: 1 },
      { lon: -179, lat: 2 },
      { lon: -170, lat: 3 },
    ]);

    expect(pieces.map((p) => p.map((q) => q.lon))).toEqual([
      [170, 179],
      [-179, -170],
    ]);
  });

  it("keeps a path that does not cross whole and drops a piece of one point", () => {
    expect(
      splitAtAntimeridian([
        { lon: 10, lat: 0 },
        { lon: 20, lat: 0 },
      ]),
    ).toHaveLength(1);
    expect(
      splitAtAntimeridian([
        { lon: 179, lat: 0 },
        { lon: -179, lat: 0 },
      ]),
    ).toEqual([]);
  });
});

describe("drawnRuns", () => {
  const crossing = [
    { ut: 0, lon: 170, lat: 0 },
    { ut: 1, lon: 179, lat: 0 },
    { ut: 2, lon: -179, lat: 0 },
    { ut: 3, lon: -170, lat: 0 },
  ];
  const whole = [
    { ut: 0, lon: 10, lat: 0 },
    { ut: 1, lon: 20, lat: 0 },
    { ut: 2, lon: 30, lat: 0 },
    { ut: 3, lon: 40, lat: 0 },
  ];

  it("counts a run that crosses once, however many pieces it is drawn in", () => {
    const crossed = drawnRuns([{ path: crossing }, { path: whole }]);
    const kept = drawnRuns([{ path: whole }, { path: whole }]);

    expect(crossed.pieces).toHaveLength(3);
    expect(crossed.count).toBe(2);
    expect(runLineOpacity(crossed.count)).toBe(runLineOpacity(kept.count));
  });

  it("draws each run to its end, wherever the Timeline stands", () => {
    expect(drawnRuns([{ path: whole }]).pieces).toEqual([whole]);
  });
});

describe("splitAtSeam", () => {
  it("breaks a path where it jumps a whole map across, so no piece spans the map", () => {
    const pieces = splitAtSeam(
      [{ x: 900 }, { x: 980 }, { x: 10 }, { x: 80 }],
      1000,
    );

    expect(pieces.map((p) => p.map((q) => q.x))).toEqual([
      [900, 980],
      [10, 80],
    ]);
  });

  it("keeps a path whose steps are short and drops a piece of one point", () => {
    expect(splitAtSeam([{ x: 100 }, { x: 400 }], 1000)).toHaveLength(1);
    expect(splitAtSeam([{ x: 980 }, { x: 10 }], 1000)).toEqual([]);
  });
});
