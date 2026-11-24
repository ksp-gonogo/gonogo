import { describe, expect, it } from "vitest";
import {
  APART_SHARE,
  craftGeometry,
  craftOrbitFigure,
  orbitSpread,
} from "./craft";
import { type Elements, norm, orbitalPeriod } from "./kepler";
import { conicGeometry, pathOf } from "./testing/conicGeometry";

const MU = 3.5316e12;
const circular = (sma: number, meanAnomaly: number, inc = 0): Elements => ({
  sma,
  ecc: 0,
  inc,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: meanAnomaly,
  epoch: 0,
  mu: MU,
});

const geometry = conicGeometry;

describe("craftGeometry", () => {
  const target = circular(700_000, 1);
  const chaser = circular(700_000, 1 - 400 / 700_000);

  it("draws two craft sharing one orbit as one line, 400 m apart", () => {
    const g = geometry(chaser, target, 0);
    expect(g).not.toBeNull();
    expect(g?.apart).toBe(false);
    expect(g?.range).toBeCloseTo(400, 1);
    expect(g?.relative[1]).toBeCloseTo(-400, 1);
    expect(Math.abs(g?.relative[0] ?? 1)).toBeLessThan(0.2);
    expect(Math.abs(g?.relative[2] ?? 1)).toBeLessThan(1e-6);
    expect(g?.phase).toBeCloseTo((400 / 700_000) * (180 / Math.PI), 4);
  });

  it("draws a target in another orbit as two lines", () => {
    const g = geometry(circular(700_000, 0), circular(800_000, 0.4), 0);
    expect(g?.apart).toBe(true);
  });

  it("puts a craft in a higher orbit at positive radial", () => {
    const g = geometry(circular(700_100, 0), circular(700_000, 0), 0);
    expect(g?.relative[0]).toBeCloseTo(100, 3);
  });

  it("reads the phase as positive when the target leads, by the angle between them at the body", () => {
    expect(
      geometry(circular(700_000, 0), circular(700_000, 0.5), 0)?.phase,
    ).toBeCloseTo((0.5 * 180) / Math.PI, 6);
    expect(
      geometry(circular(700_000, 0.5), circular(700_000, 0), 0)?.phase,
    ).toBeCloseTo((-0.5 * 180) / Math.PI, 6);
  });

  it("reads the angle between the two planes", () => {
    expect(
      geometry(circular(700_000, 0, 0), circular(700_000, 1, 10), 0)
        ?.relativeInclination,
    ).toBeCloseTo(10, 6);
  });

  it("answers null while a path does not reach the instant", () => {
    const later = pathOf(target, 100);
    const figure = craftOrbitFigure(pathOf(chaser), later, 100, {
      chaser: null,
      target: null,
    });
    if (!figure) throw new Error("no figure");
    expect(
      craftGeometry({ chaser: pathOf(chaser), target: later, ut: 0, figure }),
    ).toBeNull();
  });

  it("marks the target's place at a closest approach still ahead, and ignores one already past", () => {
    const ahead = geometry(chaser, target, 0, {
      approach: { time: 60, distance: 12 },
    });
    expect(ahead?.plane.targetAtApproach).not.toBeNull();
    expect(ahead?.approachRelative).not.toBeNull();
    expect(ahead?.approach?.distance).toBe(12);
    const past = geometry(chaser, target, 100, {
      approach: { time: 60, distance: 12 },
    });
    expect(past?.plane.targetAtApproach).toBeNull();
    expect(past?.approach).toBeNull();
  });

  it("predicts a track of 61 points", () => {
    expect(geometry(chaser, target, 0)?.track).toHaveLength(61);
  });

  it("predicts a straight track when a craft closes on the same orbit with a small speed difference", () => {
    const g = geometry(
      circular(700_000, 1 - 100 / 700_000),
      circular(700_000, 1),
      0,
      { approach: { time: 60, distance: 100 } },
    );
    for (const p of g?.track ?? [])
      expect(Math.abs(p[1] + 100)).toBeLessThan(0.5);
  });
});

describe("craftOrbitFigure", () => {
  it("draws a circle at its radius in an orthonormal plane", () => {
    const figure = craftOrbitFigure(
      pathOf(circular(700_000, 0)),
      pathOf(circular(700_000, 0)),
      0,
      { chaser: orbitalPeriod(circular(700_000, 0)), target: null },
    );
    expect(norm(figure?.e1 ?? [0, 0, 0])).toBeCloseTo(1, 9);
    expect(norm(figure?.e2 ?? [0, 0, 0])).toBeCloseTo(1, 9);
    for (const [x, y] of figure?.chaserOrbit ?? [])
      expect(Math.hypot(x, y)).toBeCloseTo(700_000, 0);
  });
});

describe("orbitSpread", () => {
  it("is zero for the same line and above the apart share for a clearly different one", () => {
    const circle = (r: number): [number, number][] =>
      Array.from({ length: 60 }, (_, k) => [
        r * Math.cos(k / 9.5),
        r * Math.sin(k / 9.5),
      ]);
    expect(orbitSpread(circle(100), circle(100))).toBeCloseTo(0, 9);
    expect(orbitSpread(circle(100), circle(120))).toBeGreaterThan(APART_SHARE);
  });
});

describe("a port-to-port relative position", () => {
  const chaser = circular(700_000, 1 - 100 / 700_000);
  const target = circular(700_000, 1);
  const approach = { time: 60, distance: 20 };

  it("replaces the centre-of-mass figure, and the range follows it", () => {
    const fromPaths = geometry(chaser, target, 0, { approach });
    const given = geometry(chaser, target, 0, {
      approach,
      relative: [0.1, -100, 0],
    });
    expect(fromPaths?.relative[0]).toBeCloseTo(0, 1);
    expect(given?.relative).toEqual([0.1, -100, 0]);
    expect(given?.range).toBeCloseTo(Math.hypot(0.1, 100), 6);
  });

  it("moves the predicted track and the closest-approach point by the same offset, so the track still starts at the mark", () => {
    const fromPaths = geometry(chaser, target, 0, { approach });
    const given = geometry(chaser, target, 0, {
      approach,
      relative: [16, -100, 0],
    });
    const start = given?.track?.[0];
    expect(start?.[0]).toBeCloseTo(16, 6);
    expect(start?.[1]).toBeCloseTo(fromPaths?.track?.[0]?.[1] ?? Number.NaN, 6);
    expect(
      (given?.approachRelative?.[0] ?? 0) -
        (fromPaths?.approachRelative?.[0] ?? 0),
    ).toBeCloseTo(16 - (fromPaths?.relative[0] ?? 0), 6);
  });
});
