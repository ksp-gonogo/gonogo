import "@ksp-gonogo/components";
import { getComponent } from "@ksp-gonogo/core";
import { describe, expect, it } from "vitest";
import { applyMinSizes } from "../components/Dashboard/layoutNormalization";

describe("the Flight Plan tile's width", () => {
  it("opens at 9 columns or more", () => {
    expect(getComponent("flight-plan")?.defaultSize?.w).toBeGreaterThanOrEqual(
      9,
    );
  });

  it("widens a tile saved narrower than 9 columns to 9, keeping its height", () => {
    const [tile] = applyMinSizes(
      [{ i: "fp", x: 0, y: 0, w: 6, h: 10 }],
      [{ i: "fp", componentId: "flight-plan" }],
    );

    expect(tile).toMatchObject({ w: 9, minW: 9, h: 10 });
  });
});
