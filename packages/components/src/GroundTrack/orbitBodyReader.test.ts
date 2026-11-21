import { describe, expect, it } from "vitest";
import { orbitBodyReader } from "./useSeriesTrail";

const orbit = (validAt: number, body: number) => ({
  validAt,
  payload: { referenceBodyIndex: body },
});

describe("the body the craft orbits at a moment", () => {
  const orbits = [orbit(0, 1), orbit(100, 1), orbit(200, 5), orbit(300, 5)];

  it("is the body of the latest sample at or before the moment", () => {
    const at = orbitBodyReader(orbits);
    expect([-1, 0, 99, 100, 199, 200, 350].map(at)).toEqual([
      undefined,
      1,
      1,
      1,
      1,
      5,
      5,
    ]);
  });

  it("gives the same answer for moments asked out of order as for each on its own", () => {
    const order = [350, 50, 250, 0, 199, 400, -5, 100];
    const together = orbitBodyReader(orbits);
    for (const ut of order)
      expect(together(ut)).toBe(orbitBodyReader(orbits)(ut));
  });

  it("keeps the last body named when a sample names none, and knows none before the first", () => {
    const at = orbitBodyReader([
      orbit(10, 2),
      { validAt: 20, payload: {} },
      { validAt: 30 },
    ]);
    expect(at(5)).toBeUndefined();
    expect(at(25)).toBe(2);
    expect(at(40)).toBe(2);
  });

  it("answers an empty run of samples with no body", () => {
    expect(orbitBodyReader([])(10)).toBeUndefined();
  });
});
