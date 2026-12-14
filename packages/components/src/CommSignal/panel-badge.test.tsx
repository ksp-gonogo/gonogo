import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import { Quality, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import {
  Panel,
  PanelBadgesProvider,
  useWidgetBadges,
} from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
import "./badge";

function CommSignalPanelHeader() {
  const badges = useWidgetBadges();
  return (
    <PanelBadgesProvider badges={badges}>
      <Panel panelTitle="COMMNET">body</Panel>
    </PanelBadgesProvider>
  );
}

function renderPanel(fixture: StreamFixture) {
  return render(
    <fixture.Provider>
      <WidgetMetaContext.Provider
        value={{ componentId: "comm-signal", contributionSlots: [] }}
      >
        <ContributionsProvider>
          <CommSignalPanelHeader />
        </ContributionsProvider>
      </WidgetMetaContext.Provider>
    </fixture.Provider>,
  );
}

describe("CommSignal panel badge (comm-signal-no-signal-badge contribution)", () => {
  let fixture: StreamFixture;
  let unmount: (() => void) | undefined;

  beforeEach(() => {
    fixture = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
  });

  it("shows no badge before either channel has delivered a sample", () => {
    unmount = renderPanel(fixture).unmount;
    expect(screen.queryByText("No signal")).toBeNull();
  });

  it("shows no badge while the link is current", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: true });
      fixture.emit("vessel.comms", { connected: true, signalStrength: 0.87 });
    });
    await waitFor(() => expect(screen.getByText("COMMNET")).toBeTruthy());
    expect(screen.queryByText("No signal")).toBeNull();
  });

  it("says the stream was lost, not that there is no signal, when the connection to the game drops", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: true });
      fixture.emit("vessel.comms", { connected: true, signalStrength: 0.87 });
    });
    await waitFor(() => expect(screen.getByText("COMMNET")).toBeTruthy());

    act(() => {
      fixture.store.setTransportConnected(false);
      fixture.store.beginFrame();
    });

    await waitFor(() =>
      expect(screen.getAllByText("Stream lost")).toHaveLength(1),
    );
    expect(screen.queryByText("No signal")).toBeNull();
  });

  it("shows no badge while a recording is replayed over a live link", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: true });
      fixture.emit(
        "vessel.comms",
        { connected: false, signalStrength: 0 },
        { staleness: Staleness.Recorded, quality: Quality.Loaded },
      );
    });
    await waitFor(() => expect(screen.getByText("COMMNET")).toBeTruthy());

    expect(screen.queryByText("No signal")).toBeNull();
  });

  it("shows no badge while a link left held by a time jump waits for its next report", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: true }, { staleness: 1 });
      fixture.emit(
        "vessel.comms",
        { connected: true, signalStrength: 0.87 },
        { staleness: 1 },
      );
    });
    await waitFor(() => expect(screen.getByText("COMMNET")).toBeTruthy());
    expect(screen.queryByText("No signal")).toBeNull();
  });
});
