import { drawRuns, ERROR_SOURCES, nominal, valueAt } from "./errorSources";

describe("drawing runs from the error sources", () => {
  it("gives the same draws for the same seed, and others for another", () => {
    const a = drawRuns(ERROR_SOURCES, 7, 2, 8);
    expect(drawRuns(ERROR_SOURCES, 7, 2, 8)).toEqual(a);
    expect(drawRuns(ERROR_SOURCES, 8, 2, 8)).not.toEqual(a);
  });

  it("spans every source from end to end inside each batch", () => {
    const size = 8;
    const runs = drawRuns(ERROR_SOURCES, 1, 3, size);
    expect(runs).toHaveLength(24);
    for (const source of ERROR_SOURCES) {
      const edges = Array.from({ length: size + 1 }, (_, i) =>
        valueAt(source.distribution, i / size),
      );
      for (let b = 0; b < 3; b++) {
        const slices = runs
          .slice(b * size, (b + 1) * size)
          .map((run) => edges.findIndex((edge) => run[source.id] < edge) - 1)
          .sort((x, y) => x - y);
        expect(slices).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      }
    }
  });

  it("puts a source's nominal value at the middle of its distribution and cuts it off 2.5 standard deviations out", () => {
    for (const source of ERROR_SOURCES)
      expect(valueAt(source.distribution, 0.5)).toBeCloseTo(nominal(source), 6);
    const aero = { kind: "normal", mean: 1, sd: 0.06 } as const;
    expect(valueAt(aero, 0)).toBeCloseTo(0.85, 6);
    expect(valueAt(aero, 1)).toBeCloseTo(1.15, 6);
    /* One standard deviation either side holds 68.3% of a whole bell, and 69.1% of one cut off at 2.5. */
    expect(valueAt(aero, 0.5 + 0.6912 / 2)).toBeCloseTo(1.06, 3);
    const timing = { kind: "log-normal", median: 0.3, factor: 1.6 } as const;
    expect(valueAt(timing, 1)).toBeCloseTo(0.3 * 1.6 ** 2.5, 6);
    expect(valueAt(timing, 0)).toBeGreaterThan(0);
  });

  it("names each source once", () => {
    const ids = ERROR_SOURCES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
