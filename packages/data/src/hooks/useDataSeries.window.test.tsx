import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import type { SeriesRange } from "../types";
import { useSeriesWindow } from "./useDataSeries";

const KEY = "vessel.flight.altitudeAsl";

function mount(windowSec: number, leadIn = false) {
  const wall = createFakeWallClock(0);
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  const seen: { range: SeriesRange } = { range: { t: [], v: [] } };
  function Probe() {
    seen.range = useSeriesWindow(KEY, windowSec, undefined, { leadIn });
    return null;
  }
  render(
    <TelemetryProvider client={client} store={store}>
      <Probe />
    </TelemetryProvider>,
  );
  let at = 0;
  /** One sample every `step` seconds of game time up to `endUt`. */
  const run = (endUt: number, step: number) => {
    act(() => {
      while (at + step <= endUt) {
        at += step;
        wall.advanceBy(step);
        transport.emit(
          "vessel.flight",
          { altitudeAsl: at },
          { validAt: at, deliveredAt: at },
        );
      }
      clock.emitFrame();
      store.beginFrame();
    });
  };
  return { run, seen, store };
}

const widestGap = (t: readonly number[]) =>
  Math.max(...t.slice(1).map((v, i) => v - t[i]));

describe("useSeriesWindow: a window longer than the point cap covers", () => {
  it("keeps points spread across the whole window", () => {
    const { run, seen, store } = mount(86_400);
    run(20_000, 1);

    const { t } = seen.range;
    expect(t[0]).toBe(1);
    expect(t.at(-1)).toBe(20_000);
    expect(t.length).toBeLessThanOrEqual(1500);
    /* An even share of the older half is a sample every 26 s; thinning in rounds leaves no gap over three of those. */
    expect(widestGap(t)).toBeLessThanOrEqual(80);
    expect(store.getTimeline("vessel.flight").size).toBeLessThanOrEqual(1500);
  });

  it("keeps the newest samples at full resolution", () => {
    const { run, seen } = mount(86_400);
    run(20_000, 1);

    expect(widestGap(seen.range.t.slice(-700))).toBe(1);
  });

  it("keeps early history through a warp that spreads the samples out", () => {
    const { run, seen } = mount(86_400);
    run(3_000, 1);
    run(80_000, 50);

    const { t } = seen.range;
    expect(t[0]).toBe(1);
    expect(widestGap(t)).toBeLessThanOrEqual(150);
  });

  it("drops what has left the window before thinning anything inside it", () => {
    const { run, seen } = mount(1_000);
    run(5_000, 1);

    const { t } = seen.range;
    expect(widestGap(t)).toBe(1);
    expect(t.length).toBeGreaterThanOrEqual(1000);
  });
});

describe("useSeriesWindow: the sample that opens the window", () => {
  it("hands back the last sample before the window when asked to lead in", () => {
    const { run, seen } = mount(3_600, true);
    run(10_000, 1_000);

    expect(seen.range.t).toEqual([6_000, 7_000, 8_000, 9_000, 10_000]);
  });

  it("leads in with a sample more than a window before the window's start", () => {
    const { run, seen } = mount(300, true);
    run(10_000, 1_000);

    expect(seen.range.t).toEqual([9_000, 10_000]);
  });

  it("holds to the window alone otherwise", () => {
    const { run, seen } = mount(3_600);
    run(10_000, 1_000);

    expect(seen.range.t).toEqual([7_000, 8_000, 9_000, 10_000]);
  });
});
