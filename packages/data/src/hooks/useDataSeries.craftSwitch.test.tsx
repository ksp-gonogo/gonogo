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
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { useDataSeries } from "./useDataSeries";

const ROCKET = "c8c55ca9-cffa-404c-8c48-18f44d07b997";
const STATION = "cff993c6-8457-436c-b65a-ea0ece8490c8";

function Probe() {
  const altitude = useDataSeries("vessel.flight.altitudeAsl", 1200);
  return <div data-testid="altitudes">{altitude.v.map(Number).join(",")}</div>;
}

function mount() {
  const wall = createFakeWallClock(1000);
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  render(
    <TelemetryProvider client={client} store={store}>
      <Probe />
    </TelemetryProvider>,
  );
  const frame = () => {
    clock.emitFrame();
    store.beginFrame();
  };
  return {
    activate: (vesselId: string, ut: number) => {
      transport.emit(
        "ksp.activeVessel",
        { vesselId, name: vesselId },
        { validAt: ut, deliveredAt: ut },
      );
      frame();
    },
    fly: (
      vesselId: string,
      altitudeAsl: number,
      validAt: number,
      deliveredAt = validAt,
    ) => {
      transport.emit(
        "vessel.flight",
        { altitudeAsl, meta: { source: `vessel:${vesselId}` } },
        { source: `fleet.${vesselId}`, validAt, deliveredAt },
      );
      frame();
    },
  };
}

const altitudes = () => {
  const text = screen.getByTestId("altitudes").textContent ?? "";
  return text === "" ? [] : text.split(",").map(Number);
};

/**
 * The order a real game sent these in: on a switch the mod hands over the new
 * craft's past readings at the times they were taken, which fall while the
 * other craft was being flown.
 */
describe("useDataSeries across a switch of craft", () => {
  it("draws only the active craft's own readings, its past ones included", async () => {
    const { activate, fly } = mount();
    act(() => {
      activate(ROCKET, 77950);
      fly(ROCKET, 75, 77950.8);
      fly(ROCKET, 4781, 77980.4);
      fly(ROCKET, 5026, 77981.5);
      fly(ROCKET, 54, 78044.9);
    });
    expect(altitudes()).toEqual([75, 4781, 5026, 54]);

    act(() => {
      activate(STATION, 78095);
      fly(STATION, 3000002, 78095.2);
      fly(STATION, 3000001, 77981.2, 78095.2);
      fly(STATION, 3000000, 77461.6, 78095.2);
    });
    expect(altitudes()).toEqual([3000000, 3000001, 3000002]);

    act(() => {
      activate(ROCKET, 78200);
      fly(ROCKET, 80, 78200.1);
    });
    expect(altitudes()).toEqual([75, 4781, 5026, 54, 80]);
    await act(async () => {});
  });
});
