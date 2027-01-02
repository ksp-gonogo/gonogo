import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { TrackingStationComponent } from "./index";

/** With no craft to follow, the picture is the home world's. */

const META = {
  componentId: "tracking-station",
  contributionSlots: ["tracking-station.entities"] as const,
};

const BODIES = [
  {
    index: 0,
    name: "Kerbol",
    parentIndex: null,
    radius: 261_600_000,
    gravParameter: 1.1723328e18,
    isHome: false,
    orbit: null,
  },
  {
    index: 1,
    name: "Kerbin",
    parentIndex: 0,
    radius: 600_000,
    gravParameter: 3.5316e12,
    isHome: true,
    orbit: {
      sma: 13_599_840_256,
      ecc: 0,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
    },
  },
];

describe("Tracking Station with no craft", () => {
  it("centres on the home world, not the root star", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <WidgetMetaContext.Provider value={META}>
          <ContributionsProvider>
            <TrackingStationComponent config={{}} id="sv-home" w={10} h={14} />
          </ContributionsProvider>
        </WidgetMetaContext.Provider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("trackingStation.bodies", { bodies: BODIES });
    });
    await act(async () => {});
    expect(screen.getByText(/^Frame:/).textContent).toBe("Frame: Kerbin");
  });
});
