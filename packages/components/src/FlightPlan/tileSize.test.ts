import { getComponent } from "@ksp-gonogo/core";
import { describe, expect, it } from "vitest";
import "./index";

describe("the Flight Plan tile's default size", () => {
  /* At 1280 px a tile n columns wide is about 35.5n - 20 px. The header holds "FLIGHT PLAN" and its widest state, "Out of date · Simulating", side by side from 406 px, which is 12 columns; narrower, the state folds behind the header's dot. */
  it("is wide enough for the title and its widest state badge side by side on a 1280 px screen", () => {
    expect(getComponent("flight-plan")?.defaultSize?.w).toBeGreaterThanOrEqual(
      12,
    );
  });
});
