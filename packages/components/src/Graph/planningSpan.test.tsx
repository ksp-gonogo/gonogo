import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { resetModeViewForTests } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { GraphComponent } from "./index";

const START = 1000;
const END = 1600;
const CHART = 'svg[aria-label^="Telemetry line chart"]';

let restoreResizeObserver: () => void = () => {};
let said = 0;

/** The mode the mod states for a predicted flight from `START` to `END`, with the timeline cursor at `at`. */
function planningAt(at: number) {
  said += 1;
  return {
    state: {
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
      inputs: [],
      noTimeline: "",
      entry: 1,
      timeline: {
        startUt: START,
        endUt: END,
        atUt: at,
        playing: false,
        rate: 1,
        launchUt: null,
        marks: [],
        rates: [],
      },
    },
    meta: { validAt: said },
  };
}

function mount() {
  const fixture = setupStreamFixture({
    pinnedUt: START,
    suspendFrames: true,
  });
  const config = {
    series: [{ id: "sma", key: "vessel.orbit.sma", axis: "auto" as const }],
    windowSec: 300,
    thresholds: [
      { id: "l", value: 679_900, axis: "primary" as const, label: "Ceiling" },
    ],
  };
  const { container } = render(
    <fixture.Provider>
      <GraphComponent config={config} id="graph-planning" w={10} h={8} />
    </fixture.Provider>,
  );
  return { fixture, container };
}

function traceXs(container: HTMLElement): number[] {
  const d =
    container
      .querySelector(`${CHART} path[d][fill="none"]`)
      ?.getAttribute("d") ?? "";
  return d
    .split(/[ML]\s*/)
    .filter(Boolean)
    .map((point) => Number(point.split(",")[0]));
}

function cursorX(container: HTMLElement): number {
  const line = container.querySelector('[data-plot-layer="timeline-cursor"]');
  return Number(line?.getAttribute("x1") ?? Number.NaN);
}

const limitPassed = (container: HTMLElement) =>
  container
    .querySelector('[data-threshold-kind="limit"]')
    ?.hasAttribute("data-threshold-passed");

describe("Graph in Planning", () => {
  beforeEach(() => {
    said = 0;
    restoreResizeObserver = installFixedSizeResizeObserver({
      width: 400,
      height: 300,
    });
  });

  afterEach(() => {
    act(() => {
      setModeLayer(undefined);
      resetModeViewForTests();
    });
    restoreResizeObserver();
  });

  it("draws the whole predicted flight and marks the timeline cursor on it", async () => {
    act(() =>
      setModeLayer({
        mode: "planning",
        entry: 1,
        modelled: true,
        frames: [],
        steps: [],
      }),
    );
    const { fixture, container } = mount();

    const first = planningAt(START);
    act(() => {
      fixture.emit("mode.state", first.state, first.meta);
      fixture.emit("vessel.orbit", { sma: 679_400 }, { validAt: START });
      fixture.emit("vessel.orbit", { sma: 679_800 }, { validAt: 1300 });
      fixture.emit("vessel.orbit", { sma: 680_000 }, { validAt: END });
    });

    /* All three samples, though two of them are after the cursor. */
    await waitFor(() => expect(traceXs(container)).toHaveLength(3));
    const xs = traceXs(container);
    expect(cursorX(container)).toBeCloseTo(xs[0], 0);
    /* The line may lie under a step's mark, so the cursor also says its time. */
    expect(container.querySelector("text[data-rule-label]")?.textContent).toBe(
      "0:00",
    );

    const moved = planningAt(1300);
    act(() => {
      fixture.emit("mode.state", moved.state, moved.meta);
      fixture.scrubTo(1300);
    });

    await waitFor(() => expect(cursorX(container)).toBeCloseTo(xs[1], 0));
    expect(traceXs(container)).toEqual(xs);
    expect(container.querySelector("text[data-rule-label]")?.textContent).toBe(
      "5:00",
    );
  });

  it("marks no cursor and keeps its trailing window outside Planning", async () => {
    const { fixture, container } = mount();

    act(() => {
      fixture.emit("vessel.orbit", { sma: 679_400 }, { validAt: START - 100 });
      fixture.emit("vessel.orbit", { sma: 679_800 }, { validAt: START });
      fixture.emit("vessel.orbit", { sma: 680_000 }, { validAt: END });
    });

    await waitFor(() => expect(traceXs(container)).toHaveLength(2));
    expect(
      container.querySelector('[data-plot-layer="timeline-cursor"]'),
    ).toBeNull();
  });

  it("colours a limit the flight passes partway and is back under by the end", async () => {
    act(() =>
      setModeLayer({
        mode: "planning",
        entry: 1,
        modelled: true,
        frames: [],
        steps: [],
      }),
    );
    const { fixture, container } = mount();

    const at = planningAt(START);
    act(() => {
      fixture.emit("mode.state", at.state, at.meta);
      fixture.emit("vessel.orbit", { sma: 679_400 }, { validAt: START });
      fixture.emit("vessel.orbit", { sma: 680_000 }, { validAt: 1300 });
      fixture.emit("vessel.orbit", { sma: 679_800 }, { validAt: END });
    });

    await waitFor(() => expect(traceXs(container)).toHaveLength(3));
    expect(limitPassed(container)).toBe(true);
  });

  it("judges a limit by the newest point outside Planning", async () => {
    const { fixture, container } = mount();

    act(() => {
      fixture.emit("vessel.orbit", { sma: 679_400 }, { validAt: START - 100 });
      fixture.emit("vessel.orbit", { sma: 680_000 }, { validAt: START - 50 });
      fixture.emit("vessel.orbit", { sma: 679_800 }, { validAt: START });
    });

    await waitFor(() => expect(traceXs(container)).toHaveLength(3));
    expect(limitPassed(container)).toBe(false);
  });
});
