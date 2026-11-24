import { describe, expect, it } from "vitest";
import { fittingMarks, layoutMarks } from "./markLayout";

describe("the Timeline's mark labels", () => {
  it("centres a label on its moment where there is room", () => {
    expect(layoutMarks([100, 400], [40, 60], 800, 4)).toEqual([80, 370]);
  });

  it("moves labels that would overlap apart, in order", () => {
    // Three marks within 6 percent of a long range, as a node, an encounter and a return are.
    expect(layoutMarks([10, 30, 48], [44, 30, 46], 800, 4)).toEqual([
      0, 48, 82,
    ]);
  });

  it("keeps the last label inside the track and moves its neighbours back", () => {
    expect(layoutMarks([720, 790], [60, 60], 800, 4)).toEqual([676, 740]);
  });
});

describe("fittingMarks", () => {
  it("prints each label on its own moment, and leaves out one that would run into the label before it", () => {
    // Three events crowded at the start of a long flight, and two far along it.
    const placed = fittingMarks(
      [10, 14, 20, 300, 520],
      [40, 40, 40, 60, 60],
      600,
      6,
    );
    expect(placed.map((p) => p.shown)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);
    // The first is held inside the track's left end, and the far ones sit centred on their moments.
    expect(placed[0].left).toBe(0);
    expect(placed[3].left).toBe(270);
    expect(placed[4].left).toBe(490);
  });

  it("prints a label again once the one it ran into is far enough behind", () => {
    const placed = fittingMarks([100, 120, 160], [40, 40, 40], 600, 6);
    expect(placed.map((p) => p.shown)).toEqual([true, false, true]);
  });
});
