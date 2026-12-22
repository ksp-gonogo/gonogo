import { describe, expect, it } from "vitest";
import { roundedTo } from "./roundedTo";

const written = (n: number, places: number) => Number(n.toFixed(places));

/* A seeded generator, so a value that differs can be found again. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Every difference found, up to a few, so a failure names the values. */
function differing(values: Iterable<number>, places: readonly number[]) {
  const found: string[] = [];
  for (const n of values)
    for (const p of places)
      if (!Object.is(roundedTo(n, p), written(n, p)) && found.length < 5)
        found.push(`${n} to ${p}: ${roundedTo(n, p)}, not ${written(n, p)}`);
  return found;
}

describe("roundedTo", () => {
  const places = [0, 1, 2, 3, 5, 7, 9];

  it("gives the number toFixed writes for values of every size a track holds", () => {
    const random = seeded(2334);
    function* values() {
      for (let i = 0; i < 400_000; i += 1) {
        const sign = random() < 0.5 ? -1 : 1;
        /* Angles in degrees, altitudes in metres, game times in seconds, and fractions far below a place. */
        yield sign * random() * 360;
        yield sign * random() * 1e7;
        yield random() * 4e9;
        yield sign * random() * 10 ** (-12 + 24 * random());
      }
    }
    expect(differing(values(), places)).toEqual([]);
  });

  it("gives the number toFixed writes at and beside every halfway value", () => {
    const random = seeded(7);
    function* values() {
      for (let i = 0; i < 200_000; i += 1) {
        const p = places[Math.floor(random() * places.length)];
        const whole = Math.floor(random() * 10 ** Math.floor(random() * 10));
        const half = (whole + 0.5) / 10 ** p;
        for (const n of [half, -half]) {
          yield n;
          /* The doubles either side of it, and a few more. */
          const step = Math.abs(n) * Number.EPSILON;
          for (let k = 1; k <= 3; k += 1) {
            yield n + k * step;
            yield n - k * step;
          }
        }
      }
    }
    expect(differing(values(), places)).toEqual([]);
  });

  it("gives the number toFixed writes for the values with rules of their own", () => {
    const special = [
      0,
      -0,
      -1e-9,
      1e-9,
      -0.004,
      0.005,
      1.005,
      2.675,
      -2.675,
      0.125,
      0.375,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_VALUE,
      Number.MIN_VALUE,
      2 ** 53,
      -(2 ** 53),
      2 ** 51 - 0.5,
      1e21,
      1e22,
      123456789.12345679,
    ];
    expect(differing(special, [...places, 12, 20])).toEqual([]);
  });
});
