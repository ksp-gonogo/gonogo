import { ScreenProvider } from "@ksp-gonogo/core";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { VantageControl } from "./VantageControl";

const HOME = "ground:Harvester Massif Station";

const ROSTER = [
  {
    id: "ground:Crater Rim Station",
    displayName: "Crater Rim Station",
    active: true,
    isHome: false,
    delayQuality: "routed",
  },
  {
    id: HOME,
    displayName: "Harvester Massif Station",
    active: true,
    isHome: true,
    isHomeFallback: true,
    delayQuality: "routed",
  },
];

describe("the command centre control in planning mode", () => {
  it("lists the live roster although the plan carries none", () => {
    const live = setupStreamFixture({ pinnedUt: 10 });
    const plan = setupStreamFixture({ pinnedUt: 10 });
    render(
      <live.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel.flight"],
            wholeCraft: true,
            client: plan.client,
            store: plan.store,
          }}
        >
          <ScreenProvider value="main">
            <VantageControl />
          </ScreenProvider>
        </TelemetryOverlayProvider>
      </live.Provider>,
    );
    act(() => {
      live.emit("commandCentre.roster", ROSTER, { vantage: HOME });
      live.store.beginFrame();
    });

    const trigger = screen.getByRole("button", {
      name: /Command centre vantage/,
    });
    expect(trigger).toHaveAccessibleName(
      "Command centre vantage: Harvester Massif Station (home)",
    );
    fireEvent.click(trigger);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByText("No command centres available")).toBeNull();
  });
});
