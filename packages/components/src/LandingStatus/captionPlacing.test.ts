import { describe, expect, it } from "vitest";
import {
  isClear,
  labelBox,
  placeAt,
  placeBeside,
  type Side,
  type Taken,
} from "./captionPlacing";

const ANYWHERE: readonly Side[] = [
  "right",
  "left",
  "above",
  "below",
  "above-left",
  "above-right",
  "below-left",
  "below-right",
];
const plot = (over: Partial<Taken> = {}): Taken => ({
  width: 400,
  height: 240,
  curves: [],
  boxes: [],
  ...over,
});

describe("where a plot's words go", () => {
  it("moves a label off a curve that runs through its first place", () => {
    const along = [
      { x: 0, y: 120 },
      { x: 400, y: 120 },
    ];
    const taken = plot({ curves: [along] });
    const at = placeBeside(
      { x: 200, y: 120 },
      "PEAK HEAT 35 km",
      ANYWHERE,
      taken,
    );
    if (!at) throw new Error("no room found");
    expect(at.y).not.toBe(120);
    expect(
      isClear(labelBox(at, "PEAK HEAT 35 km"), plot({ curves: [along] })),
    ).toBe(true);
  });

  it("keeps two labels for marks side by side apart", () => {
    const taken = plot();
    const first = placeBeside(
      { x: 200, y: 120 },
      "2.8 g 22 km",
      ["right", "below-right"],
      taken,
    );
    const second = placeBeside(
      { x: 203, y: 124 },
      "SEMI-DEPLOYED 17 km",
      ["right", "below-right"],
      taken,
    );
    if (!first || !second) throw new Error("no room found");
    expect(
      isClear(
        labelBox(second, "SEMI-DEPLOYED 17 km"),
        plot({ boxes: [labelBox(first, "2.8 g 22 km")] }),
      ),
    ).toBe(true);
  });

  it("holds a label inside the plot", () => {
    const at = placeBeside(
      { x: 396, y: 4 },
      "SEMI-DEPLOYED 17 km",
      ANYWHERE,
      plot(),
    );
    if (!at) throw new Error("no room found");
    expect(labelBox(at, "SEMI-DEPLOYED 17 km").x1).toBeLessThanOrEqual(400);
    expect(labelBox(at, "SEMI-DEPLOYED 17 km").y0).toBeGreaterThanOrEqual(0);
  });

  it("leaves a label off where there is no room for it", () => {
    const full = plot({ boxes: [{ x0: 0, y0: 0, x1: 400, y1: 240 }] });
    expect(
      placeBeside({ x: 200, y: 120 }, "FULL 1.0 km", ANYWHERE, full),
    ).toBeUndefined();
    expect(placeAt([{ x: 200, y: 120 }], "AIR 70 km", full)).toBeUndefined();
    expect(
      placeBeside(
        { x: 10, y: 10 },
        "PEAK HEAT 35 km",
        ANYWHERE,
        plot({ width: 60 }),
      ),
    ).toBeUndefined();
  });
});
