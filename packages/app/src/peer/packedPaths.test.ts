import { type Packable, pack, unpack } from "peerjs-js-binarypack";
import { describe, expect, it } from "vitest";
import { packPaths, unpackPaths } from "./packedPaths";

const point = (n: number) => ({
  ut: 1e7 + n * 1.37,
  x: n * 1000.5,
  y: 0 - n * 3,
  z: n / 7,
  vx: n * 0.25,
  vy: 0 - n,
  vz: 1 / (n + 1),
});

const reply = (paths: number, points: number) => ({
  providerId: "stock",
  paths: Array.from({ length: paths }, (_, p) => ({
    solved: true,
    kind: 1,
    centreBodyIndex: p,
    states: Array.from({ length: points }, (_, n) => point(p * points + n)),
  })),
});

describe("the points of a path answer packed for a station", () => {
  it("come back as the answer they were packed from", () => {
    const whole = reply(3, 40);
    const packed = packPaths(whole);
    expect(packed).toBeDefined();
    expect(packed?.points.byteLength).toBe(3 * 40 * 56);
    expect(unpackPaths(packed?.result, packed?.points)).toEqual(whole);
  });

  it("cross the link as bytes: over a hundred thousand points in under a megabyte more than their numbers", () => {
    const whole = reply(236, 500);
    const packed = packPaths(whole);
    const sent = pack({
      type: "sitrep-command-response",
      requestId: "r",
      result: packed?.result,
      points: packed?.points,
    } as Packable) as ArrayBuffer;
    expect(sent.byteLength).toBeLessThan(236 * 500 * 56 + 100_000);
    const arrived = unpack(sent) as { result: unknown; points: ArrayBuffer };
    expect(unpackPaths(arrived.result, arrived.points)).toEqual(whole);
  });

  it("leaves the answer it was given as it was", () => {
    const whole = reply(1, 5);
    const before = structuredClone(whole);
    packPaths(whole);
    expect(whole).toEqual(before);
  });

  it("keeps a point that is not a number as it is", () => {
    const whole = reply(1, 3);
    whole.paths[0].states[1].x = Number.NaN;
    whole.paths[0].states[2].vz = Number.POSITIVE_INFINITY;
    const packed = packPaths(whole);
    expect(unpackPaths(packed?.result, packed?.points)).toEqual(whole);
  });

  it("packs only the paths whose points are the seven numbers, and returns the rest unchanged", () => {
    const whole = {
      paths: [
        { solved: false, refusal: "No path could be computed.", states: [] },
        { solved: true, states: [{ ...point(1), extra: 1 }] },
        { solved: true, states: [point(2), point(3)] },
      ],
    };
    const packed = packPaths(whole);
    expect(packed?.points.byteLength).toBe(2 * 56);
    expect(unpackPaths(packed?.result, packed?.points)).toEqual(whole);
  });

  it("packs points whose numbers carry units, and writes a path's units once", () => {
    const units = ["ut", "m", "m", "m", "m/s", "m/s", "m/s"];
    const withUnits = (n: number) =>
      Object.fromEntries(
        Object.entries(point(n)).map(([field, magnitude], f) => [
          field,
          { magnitude, unit: units[f] },
        ]),
      );
    const whole = {
      paths: [{ solved: true, states: [withUnits(1), withUnits(2)] }],
    };
    const packed = packPaths(whole);
    expect(packed?.points.byteLength).toBe(2 * 56);
    expect(packed?.result).toEqual({
      paths: [{ solved: true, states: { packedStates: 2, units } }],
    });
    expect(unpackPaths(packed?.result, packed?.points)).toEqual(whole);
  });

  it("leaves a path as it is when a number changes unit along it or carries more than a unit", () => {
    const metres = (n: number, unit = "m") => ({
      ...point(n),
      x: { magnitude: n, unit },
    });
    expect(
      packPaths({ paths: [{ states: [metres(1), metres(2, "km")] }] }),
    ).toBeUndefined();
    expect(
      packPaths({
        paths: [
          {
            states: [
              { ...point(1), x: { magnitude: 1, unit: "m", static: true } },
            ],
          },
        ],
      }),
    ).toBeUndefined();
  });

  it("writes a negative zero as zero, as the link's packer does", () => {
    const whole = { paths: [{ states: [{ ...point(1), y: -0 }] }] };
    const packed = packPaths(whole);
    const linked = unpack(pack(whole as Packable) as ArrayBuffer);
    expect(unpackPaths(packed?.result, packed?.points)).toEqual(linked);
  });

  it("packs nothing for an answer that carries no points", () => {
    expect(packPaths({ applied: true })).toBeUndefined();
    expect(packPaths(undefined)).toBeUndefined();
    expect(
      packPaths({ paths: [{ solved: false, states: [] }] }),
    ).toBeUndefined();
  });

  it("refuses bytes that do not hold exactly the points the answer names", () => {
    const packed = packPaths(reply(2, 4));
    expect(() =>
      unpackPaths(packed?.result, packed?.points.subarray(0, 100)),
    ).toThrow();
  });
});
