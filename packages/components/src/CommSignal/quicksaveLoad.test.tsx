import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  Panel,
  PanelBadgesProvider,
  useWidgetBadges,
} from "@ksp-gonogo/ui-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequiresGuard } from "../shared/RequiresGuard";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "./badge";

function CommSignalPanel() {
  const badges = useWidgetBadges();
  return (
    <PanelBadgesProvider badges={badges}>
      <Panel panelTitle="COMMNET">body</Panel>
    </PanelBadgesProvider>
  );
}

describe("CommNet Signal across a quicksave load", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function mount(delaySeconds = 0) {
    vi.useFakeTimers();
    const fixture = setupStreamFixture({
      pinnedUt: 10,
      delaySeconds,
      suspendFrames: true,
    });
    render(
      <fixture.Provider>
        <WidgetMetaContext.Provider
          value={{ componentId: "comm-signal", contributionSlots: [] }}
        >
          <ContributionsProvider>
            <RequiresGuard
              awaitsFirstSignal={{ heading: "COMMNET" }}
              title="COMMNET"
            >
              <CommSignalPanel />
            </RequiresGuard>
          </ContributionsProvider>
        </WidgetMetaContext.Provider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("comms.link", { connected: true });
      fixture.emit("vessel.comms", { connected: true, signalStrength: 0.87 });
    });
    return fixture;
  }
  const noSignal = () => screen.queryByText("No signal");

  it("never reads No signal while the scene reloads and the link is null, and is live again after", () => {
    const fixture = mount();
    expect(screen.getByText("COMMNET")).toBeTruthy();
    expect(noSignal()).toBeNull();

    act(() => {
      fixture.store.setGameState("loading", "FLIGHT");
      vi.advanceTimersByTime(1000);
      fixture.emitFrame();
    });
    expect(noSignal()).toBeNull();
    expect(screen.queryByText(/awaiting first signal/i)).toBeNull();
    expect(screen.getByText("body")).toBeTruthy();

    act(() => {
      fixture.emit("comms.link", null);
    });
    expect(noSignal()).toBeNull();

    act(() => {
      fixture.store.setGameState("ready", "FLIGHT");
      fixture.emitFrame();
    });
    expect(noSignal()).toBeNull();

    act(() => {
      fixture.emit("comms.link", { connected: true });
      fixture.emit("vessel.comms", { connected: true, signalStrength: 0.87 });
    });
    expect(noSignal()).toBeNull();
    expect(screen.queryByText(/awaiting first signal/i)).toBeNull();
  });

  it("awaits the first signal once the load has ended, until the loaded game reports, and never reads No signal", () => {
    const fixture = mount(5);
    const awaiting = () => screen.queryByText(/awaiting first signal/i);

    act(() => {
      fixture.store.setGameState("loading", "FLIGHT");
      vi.advanceTimersByTime(1000);
      for (const topic of ["comms.link", "vessel.comms"]) {
        fixture.transport.emitRaw({
          type: "event",
          topic,
          name: "timeline-reset",
          keptThroughUt: 10,
          meta: makeMeta({ validAt: 5, timelineEpoch: 1 }),
        });
      }
      fixture.emitFrame();
    });
    expect(awaiting()).toBeNull();
    expect(noSignal()).toBeNull();

    act(() => {
      fixture.store.setGameState("ready", "FLIGHT");
      fixture.emitFrame();
    });
    expect(awaiting()).toBeTruthy();
    expect(noSignal()).toBeNull();

    act(() => {
      // One delay old as it arrives, as the mod sends it.
      const loaded = { validAt: 0, deliveredAt: 5, timelineEpoch: 1 };
      fixture.emit("comms.link", { connected: true }, loaded);
      fixture.emit(
        "vessel.comms",
        { connected: true, signalStrength: 0.87 },
        loaded,
      );
    });
    expect(awaiting()).toBeNull();
    expect(noSignal()).toBeNull();
    expect(screen.getByText("body")).toBeTruthy();
  });
});
