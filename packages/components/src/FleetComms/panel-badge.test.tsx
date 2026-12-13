import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import {
  NULL_DISPLAY,
  Panel,
  PanelBadgesProvider,
  useWidgetBadges,
} from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
// Importing the real module registers the badge contribution and its Processor; nothing else here registers anything.
import "./badge";

/**
 * The comms link badge reaches TrackingStation's header through the contribution
 * slot, wired the same chain the app's `GridItemContent` does. A stand-in
 * header replaces the real diagram, which needs fixtures irrelevant to the
 * badge.
 */

function TrackingStationPanelHeader() {
  const badges = useWidgetBadges();
  return (
    <PanelBadgesProvider badges={badges}>
      <Panel panelTitle="SYSTEM">diagram</Panel>
    </PanelBadgesProvider>
  );
}

function renderPanel(fixture: StreamFixture) {
  return render(
    <fixture.Provider>
      <WidgetMetaContext.Provider
        value={{ componentId: "tracking-station", contributionSlots: [] }}
      >
        <ContributionsProvider>
          <TrackingStationPanelHeader />
        </ContributionsProvider>
      </WidgetMetaContext.Provider>
    </fixture.Provider>,
  );
}

describe("TrackingStation panel badge (fleet-comms-badge contribution)", () => {
  let fixture: StreamFixture;
  let unmount: (() => void) | undefined;

  beforeEach(() => {
    fixture = setupStreamFixture({
      pinnedUt: 100,
      suspendFrames: true,
    });
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
  });

  it("says the link is awaited, never NO LINK, before comms.link has ever delivered a sample", async () => {
    unmount = renderPanel(fixture).unmount;
    // The link is judged once a frame, and the fixture mints none by itself.
    act(() => {
      fixture.store.beginFrame();
    });
    expect(
      await screen.findByText("Awaiting first signal"),
    ).toBeInTheDocument();
    expect(screen.queryByText("NO COMMS LINK")).toBeNull();
  });

  it("shows LINK once comms.link reports a connection", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: true });
    });
    await waitFor(() =>
      expect(screen.getByText("COMMS LINKED")).toBeInTheDocument(),
    );
  });

  it("shows NO LINK for a positively-reported outage", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: false });
    });
    await waitFor(() =>
      expect(screen.getByText("NO COMMS LINK")).toBeInTheDocument(),
    );
  });

  it("drops a previous craft's NO LINK once comms.link says nothing is reported", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("comms.link", { connected: false });
    });
    await waitFor(() =>
      expect(screen.getByText("NO COMMS LINK")).toBeInTheDocument(),
    );

    act(() => {
      fixture.emit("comms.link", { connected: null });
    });
    await waitFor(() =>
      expect(screen.getByText(`COMMS ${NULL_DISPLAY}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText("NO COMMS LINK")).toBeNull();
  });

  it("judges no link with no vessel, whatever the last craft's link said", async () => {
    unmount = renderPanel(fixture).unmount;
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      fixture.emit("comms.link", { connected: false });
    });
    await waitFor(() =>
      expect(screen.getByText("NO COMMS LINK")).toBeInTheDocument(),
    );

    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "SpaceCenter" });
    });
    await waitFor(() => expect(screen.queryByText("NO COMMS LINK")).toBeNull());
    expect(screen.queryByText(`COMMS ${NULL_DISPLAY}`)).toBeNull();
  });
});
