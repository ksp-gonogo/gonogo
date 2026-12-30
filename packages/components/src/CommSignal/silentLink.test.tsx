import {
  ContributionsProvider,
  useAwaitingFirstSignal,
  WidgetMetaContext,
} from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  Panel,
  PanelBadgesProvider,
  useWidgetBadges,
} from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "./badge";

function CommSignalPanel() {
  const badges = useWidgetBadges();
  return (
    <PanelBadgesProvider badges={badges}>
      <Panel panelTitle="COMMNET">
        {useAwaitingFirstSignal() ? "awaiting" : "heard"}
      </Panel>
    </PanelBadgesProvider>
  );
}

function linkHeardOnce() {
  const fixture = setupStreamFixture({ suspendFrames: true });
  render(
    <fixture.Provider>
      <WidgetMetaContext.Provider
        value={{ componentId: "comm-signal", contributionSlots: [] }}
      >
        <ContributionsProvider>
          <CommSignalPanel />
        </ContributionsProvider>
      </WidgetMetaContext.Provider>
    </fixture.Provider>,
  );
  const deliver = (topic: string, payload: unknown, ut: number) =>
    fixture.emit(topic, payload, { validAt: ut, deliveredAt: ut });
  // A Topic the ground sends whatever the craft does, which keeps the game clock moving.
  const groundReports = (ut: number) =>
    deliver("commandCentre.activeVesselDelay", { centres: [] }, ut);
  act(() => {
    groundReports(100);
    deliver("comms.link", { connected: true }, 100);
    deliver("vessel.comms", { connected: true, signalStrength: 0.87 }, 100);
  });
  expect(screen.getByText("heard")).toBeTruthy();
  return {
    playOnTo(to: number) {
      act(() => {
        for (let ut = 101; ut <= to; ut++) {
          fixture.wall.advanceBy(1);
          groundReports(ut);
        }
      });
    },
    leapTo(ut: number) {
      act(() => groundReports(ut));
    },
  };
}

describe("a craft whose link reports stop", () => {
  it("keeps its last report and reads No signal while the game runs on", () => {
    const game = linkHeardOnce();
    game.playOnTo(300);
    expect(screen.getByText("heard")).toBeTruthy();
    expect(screen.getByText("No signal")).toBeTruthy();
  });

  it("awaits the first signal once the clock leaps past the last report, silent before it or not", () => {
    const game = linkHeardOnce();
    game.playOnTo(300);
    expect(screen.getByText("No signal")).toBeTruthy();
    game.leapTo(5000);
    expect(screen.getByText("awaiting")).toBeTruthy();
    expect(screen.queryByText("No signal")).toBeNull();
  });
});
