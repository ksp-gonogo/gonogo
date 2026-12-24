import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { TrackingStationComponent } from "./index";
import "./vesselOrbitsContribution";

const META = {
  componentId: "tracking-station",
  contributionSlots: ["tracking-station.entities"] as const,
};

describe("TrackingStation: the relay graph before the link's first report", () => {
  it("says it is awaiting the first signal until the link reports, whatever the relay graph has done", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });

    render(
      <fixture.Provider>
        <WidgetMetaContext.Provider value={META}>
          <ContributionsProvider>
            <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
          </ContributionsProvider>
        </WidgetMetaContext.Provider>
      </fixture.Provider>,
    );

    expect(
      screen.getByText(/Comms network · Awaiting first signal/),
    ).toBeTruthy();

    act(() => {
      fixture.emit("comms.network", {
        nodes: [{ id: "home", displayName: "KSC", kind: 0 }],
        edges: [],
        meta: { source: "game" },
      });
    });
    expect(
      screen.getByText(/Comms network · Awaiting first signal/),
    ).toBeTruthy();

    act(() => {
      fixture.emit("comms.link", { connected: true });
    });
    expect(screen.queryByText(/Awaiting first signal/)).toBeNull();
    expect(screen.getByText(/Comms network from/)).toBeTruthy();
  });
});

describe("TrackingStation: the craft the relay graph came from", () => {
  it("names a destroyed craft the command centre still lists, after the game stops naming it", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("trackingStation.catalog", {
        entries: [{ vesselId: "3de1eec8-0000", name: "Lander B" }],
      });
      fixture.emit("comms.network", {
        nodes: [{ id: "home", displayName: "KSC", kind: 0 }],
        edges: [],
        meta: { source: "vessel:3de1eec8-0000" },
      });
      fixture.emit("comms.link", { connected: true });
    });

    expect(screen.getByText(/Comms network from/).textContent).toContain(
      "Lander B",
    );
  });
});

describe("TrackingStation: the relay graph while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("awaits nothing once the link has been heard", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <TrackingStationComponent config={{ frame: "Kerbin" }} id="sv" />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("comms.link", { connected: true });
    });
    expect(screen.queryByText(/Awaiting first signal/)).toBeNull();

    act(() => {
      fixture.store.setGameState("loading", "FLIGHT");
      vi.advanceTimersByTime(1000);
      fixture.emitFrame();
    });
    expect(screen.queryByText(/Awaiting first signal/)).toBeNull();
  });
});
