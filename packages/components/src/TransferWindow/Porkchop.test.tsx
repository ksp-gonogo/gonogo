import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { Porkchop } from "./Porkchop";

const cell = (depUt: number, arrUt: number, deltaV: number | null) => ({
  depUt,
  arrUt,
  tofSec: arrUt - depUt,
  deltaV,
});

describe("Porkchop", () => {
  it("paints a cell with no transfer solution in a neutral colour, not the worst of the ramp", () => {
    const { container } = render(
      <Porkchop
        nowUt={0}
        grid={{
          departureUts: [0, 100],
          arrivalUts: [200, 300],
          cells: [
            [cell(0, 200, 3000), cell(0, 300, null)],
            [cell(100, 200, 4000), cell(100, 300, 9000)],
          ],
          best: null,
          minDeltaV: 3000,
          maxDeltaV: 9000,
        }}
      />,
    );
    const worst = container.querySelector("stop")?.getAttribute("stop-color");
    const fill = (name: RegExp) =>
      screen.getByRole("gridcell", { name }).getAttribute("fill");

    expect(fill(/^No transfer solution/)).not.toBe("none");
    expect(fill(/^No transfer solution/)).not.toBe(worst);
    /* A solved cell past the top of the scale still shows as the worst. */
    expect(fill(/Δv 9\.0 km\/s/)).toBe("none");
  });

  /* A viewBox the size of the box is one unit to the pixel, so the labels stay the size they were set at however large the plot is opened. */
  it("draws its labels at one size whatever the size of the plot", () => {
    const restore = installFixedSizeResizeObserver({ width: 900, height: 700 });
    render(
      <Porkchop
        nowUt={0}
        grid={{
          departureUts: [0, 100],
          arrivalUts: [200, 300],
          cells: [
            [cell(0, 200, 3000), cell(0, 300, 5000)],
            [cell(100, 200, 4000), cell(100, 300, 9000)],
          ],
          best: null,
          minDeltaV: 3000,
          maxDeltaV: 9000,
        }}
      />,
    );
    expect(screen.getByRole("grid").getAttribute("viewBox")).toBe(
      "0 0 900 700",
    );
    restore();
  });
});
