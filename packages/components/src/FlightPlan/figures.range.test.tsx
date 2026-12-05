import { setPlanningResources } from "@ksp-gonogo/sitrep-sdk/registry";
import { act, render } from "@ksp-gonogo/test-utils";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { MergedFigure } from "./figures";
import { FigureChart, rangeBandOf } from "./figures";

const START = 1_000;

const charge: MergedFigure = {
  subject: "charge",
  unit: "EC",
  series: [
    {
      id: "charge",
      label: "Electric charge",
      source: {
        topic: "vessel.resources",
        field: "resources.ElectricCharge.current",
      },
    },
  ],
};

const sample = (t: number, low: number, high: number) => ({
  ut: START + t,
  amounts: {
    ElectricCharge: { current: high, max: 815, low, high },
  },
});

let restore: () => void;
/* The shared state is cleared before a test, once the last one's chart is unmounted. */
beforeEach(() => {
  restore = installFixedSizeResizeObserver({ width: 400, height: 200 });
  setPlanningResources(undefined);
});
afterEach(() => restore());

describe("a figure of a resource the prediction draws as a range", () => {
  it("draws the range the run holds, not the one figure before the ends part", async () => {
    const fixture = setupStreamFixture({ pinnedUt: START + 80 });
    setPlanningResources({
      samples: [
        sample(0, 815, 815),
        sample(20, 400, 815),
        sample(40, 100, 815),
        sample(73, 0, 803.9),
      ],
      marks: [],
    });
    const { container } = render(
      <fixture.Provider>
        <FigureChart
          figure={charge}
          from={START}
          to={START + 80}
          startUt={START}
        />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit(
        "vessel.resources",
        {
          resources: {
            ElectricCharge: { current: 815, max: 815, active: true },
          },
        },
        { validAt: START },
      );
      fixture.store.beginFrame();
    });
    /* The chart measures itself from a MutationObserver, which reports a microtask after the samples are drawn. */
    await act(async () => {});
    const ticks = [...container.querySelectorAll("text")]
      .map((t) => Number(t.textContent))
      .filter(Number.isFinite);
    expect(Math.min(...ticks)).toBeLessThanOrEqual(0);
    expect(Math.max(...ticks)).toBeGreaterThanOrEqual(750);
  });

  it("tints the one step it is given, over that step's stretch alone, on an axis that runs on past it", async () => {
    const fixture = setupStreamFixture({ pinnedUt: START + 80 });
    setPlanningResources({
      samples: [sample(0, 815, 815), sample(40, 100, 815), sample(80, 0, 800)],
      marks: [],
    });
    const { container } = render(
      <fixture.Provider>
        <FigureChart
          figure={charge}
          from={START}
          to={START + 80}
          startUt={START}
          highlight={{
            stepId: "up",
            kind: "launch",
            label: "Launch",
            from: START + 20,
            to: START + 40,
          }}
        />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit(
        "vessel.resources",
        {
          resources: {
            ElectricCharge: { current: 815, max: 815, active: true },
          },
        },
        { validAt: START },
      );
      fixture.store.beginFrame();
    });
    await act(async () => {});
    const widthOf = (opacity: string) => {
      const path = container.querySelector(`path[fill-opacity="${opacity}"]`);
      const xs = [
        ...(path?.getAttribute("d") ?? "").matchAll(/[ML]\s*(-?[\d.]+)/g),
      ].map((m) => Number(m[1]));
      return xs.length > 0 ? Math.max(...xs) - Math.min(...xs) : undefined;
    };
    const whole = widthOf("0.25");
    const step = widthOf("0.09");
    expect(whole).toBeGreaterThan(0);
    expect(step).toBeCloseTo((whole ?? 0) / 4, 0);
    expect(container.querySelector('[aria-label="Steps"]')).toBeNull();
  });

  it("reads the range inside a window that falls between two entries of the series, as the straight line between them", () => {
    const band = rangeBandOf(
      charge.series[0],
      {
        samples: [sample(0, 815, 815), sample(600, 0, 815)],
        marks: [],
      },
      START,
      [2, 3],
    );
    expect(band?.x).toEqual([2, 3]);
    expect(band?.y[0]).toBeCloseTo(652, 6);
    expect(band?.y[1]).toBeCloseTo(570.5, 6);
    expect(band?.y2).toEqual([815, 815]);
  });
});
