import { describe, expect, it } from "vitest";
import { type Domains, domainsBetween, ease, type Framed } from "./plotMotion";

/** The trajectory, over 400 km and 70 km of height. */
const WIDE: Framed = {
  xDomain: [0, 400],
  yDomain: [0, 70],
  craft: { x: 380, y: 10 },
  touchdown: { x: 396, y: 0 },
};
/** The side view, in metres about the site. */
const CLOSE: Framed = {
  xDomain: [-9_000, 9_000],
  yDomain: [-4_000, 4_000],
  craft: { x: -1_000, y: 3_000 },
  touchdown: { x: 1_200, y: -500 },
};

type Mark = "craft" | "touchdown";

/** Where a plot puts one of its marks, as shares of its width and height. */
function onScreen(plot: Framed, over: Domains, mark: Mark) {
  const at = plot[mark];
  if (!at) throw new Error(`no ${mark}`);
  const share = (v: number, [low, high]: [number, number]) =>
    (v - low) / (high - low);
  return [share(at.x, over.xDomain), share(at.y, over.yDomain)];
}

const closeTo = (values: number[]) => values.map((v) => expect.closeTo(v, 9));

describe("the ranges of two plots that turn into each other", () => {
  it("starts at the first plot's own range", () => {
    const [a] = domainsBetween(WIDE, CLOSE, 0);
    expect(a.xDomain).toEqual(closeTo([0, 400]));
    expect(a.yDomain).toEqual(closeTo([0, 70]));
  });

  it("ends at the second plot's own range", () => {
    const [, b] = domainsBetween(WIDE, CLOSE, 1);
    expect(b.xDomain).toEqual(closeTo([-9_000, 9_000]));
    expect(b.yDomain).toEqual(closeTo([-4_000, 4_000]));
  });

  it.each([
    0, 0.5, 1,
  ])("puts both marks in one place in both plots at %s", (share) => {
    const [a, b] = domainsBetween(WIDE, CLOSE, share);
    for (const mark of ["craft", "touchdown"] as const)
      expect(onScreen(WIDE, a, mark)).toEqual(
        closeTo(onScreen(CLOSE, b, mark)),
      );
  });

  it("has each mark half of the way across the screen at half", () => {
    const [start] = domainsBetween(WIDE, CLOSE, 0);
    const [half] = domainsBetween(WIDE, CLOSE, 0.5);
    const [, end] = domainsBetween(WIDE, CLOSE, 1);
    for (const mark of ["craft", "touchdown"] as const) {
      const from = onScreen(WIDE, start, mark);
      const to = onScreen(CLOSE, end, mark);
      expect(onScreen(WIDE, half, mark)).toEqual(
        closeTo(from.map((v, i) => (v + to[i]) / 2)),
      );
    }
  });

  it.each([
    { craft: { x: 300, y: 9_000 }, touchdown: { x: 8, y: 0 } },
    { craft: { x: 300, y: 9_000 } },
    {},
  ])("keeps two plots that fall to the right falling to the right, with %o to go by", (marks) => {
    const wide: Framed = {
      xDomain: [700, 0],
      yDomain: [0, 11_000],
      ...marks,
    };
    const square: Framed = {
      xDomain: [340, 0],
      yDomain: [0, 10_500],
      ...marks,
    };
    for (let share = 0; share <= 1; share += 0.1)
      for (const { xDomain } of domainsBetween(wide, square, share))
        expect(xDomain[0]).toBeGreaterThan(xDomain[1]);
  });

  it("keeps the craft in one place where there is no touchdown to keep", () => {
    const [a, b] = domainsBetween(
      { ...WIDE, touchdown: undefined },
      CLOSE,
      0.5,
    );
    expect(onScreen(WIDE, a, "craft")).toEqual(
      closeTo(onScreen(CLOSE, b, "craft")),
    );
  });

  it("leaves each at its own range where one has no craft", () => {
    const [a, b] = domainsBetween({ ...WIDE, craft: undefined }, CLOSE, 0.5);
    expect([a.xDomain, b.xDomain]).toEqual([
      [0, 400],
      [-9_000, 9_000],
    ]);
  });

  it("starts and ends at rest", () => {
    expect([ease(0), ease(0.5), ease(1)]).toEqual([0, 0.5, 1]);
    expect(ease(0.02)).toBeLessThan(0.001);
    expect(ease(0.98)).toBeGreaterThan(0.999);
  });
});
