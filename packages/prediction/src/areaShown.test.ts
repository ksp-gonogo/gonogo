import { describe, expect, it } from "vitest";
import { areaByDirection, areaShown, type ShadedPart } from "./areaShown";
import { normalize, type Vec3 } from "./math";

const part = (over: Partial<ShadedPart> = {}): ShadedPart => ({
  at: [0, 0, 0],
  turn: [0, 0, 0, 1],
  boxCentre: [0, 0, 0],
  boxSize: [1, 1, 1],
  faces: [1, 2, 3, 4, 5, 6],
  absorptivity: 1,
  ...over,
});
/* Every face one square metre. */
const cube = (over: Partial<ShadedPart> = {}) =>
  part({ faces: [1, 1, 1, 1, 1, 1], ...over });

describe("the absorbing area parts show in a direction", () => {
  it.each([
    [[1, 0, 0], 1],
    [[-1, 0, 0], 2],
    [[0, 1, 0], 3],
    [[0, -1, 0], 4],
    /* The run's third axis is the game's back. */
    [[0, 0, -1], 5],
    [[0, 0, 1], 6],
  ] as [Vec3, number][])("is the face toward %j alone", (to, area) => {
    expect(areaShown([part()], to)).toBeCloseTo(area, 12);
  });

  it("sums the faces toward a slanting direction by their cosine", () => {
    expect(areaShown([part()], [0.6, -0.8, 0])).toBeCloseTo(0.6 + 3.2, 12);
  });

  it("turns with the part and counts what the part absorbs", () => {
    /* A quarter turn about the third axis takes the part's up to the craft's left. */
    const turned = part({
      turn: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
      absorptivity: 0.5,
    });
    expect(areaShown([turned], [-1, 0, 0])).toBeCloseTo(1.5, 12);
  });

  it("leaves out a part behind another, and not one beside or before it", () => {
    const behind = cube({ at: [0, -2, 0] });
    expect(areaShown([cube(), behind], [0, 1, 0])).toBeCloseTo(1, 12);
    expect(areaShown([cube(), behind], [0, -1, 0])).toBeCloseTo(1, 12);
    expect(areaShown([cube(), behind], [1, 0, 0])).toBeCloseTo(2, 12);
  });

  it("shades with the box where it stands on the part", () => {
    /* Half the size and set to one side, the near box covers a quarter of the far one whichever way the two are turned together. */
    const near = cube({ boxSize: [0.5, 1, 0.5], absorptivity: 0 });
    const shown = areaShown([near, cube({ at: [0, -2, 0] })], [0, 1, 0]);
    expect(shown).toBeCloseTo(0.75, 12);
    const aside = { ...near, boxCentre: [5, 0, 0] as const };
    expect(areaShown([aside, cube({ at: [0, -2, 0] })], [0, 1, 0])).toBeCloseTo(
      1,
      12,
    );
  });

  it("is the same on average read between directions already worked out, though it jumps where two parts change places", () => {
    const craft = [
      part(),
      cube({ at: [0, -2, 0], boxSize: [2, 2, 2] }),
      part({ at: [1.5, 1, 0.3], boxSize: [0.5, 2, 1], absorptivity: 0.4 }),
    ];
    const shown = areaByDirection(craft);
    let off = 0;
    for (let i = 0; i < 200; i++) {
      const y = 1 - (2 * (i + 0.5)) / 200;
      const ring = Math.sqrt(1 - y * y);
      const to = normalize([
        Math.cos(2.4 * i) * ring,
        y,
        Math.sin(2.4 * i) * ring,
      ]);
      off += Math.abs(shown(to) - areaShown(craft, to)) / 200;
    }
    expect(off).toBeLessThan(0.05);
    expect(shown([0, 0, -1])).toBeCloseTo(areaShown(craft, [0, 0, -1]), 9);
  });
});
