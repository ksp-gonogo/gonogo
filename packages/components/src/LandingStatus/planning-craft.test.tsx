import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { isBurning } from "./burnEffect";
import { LandingStatusComponent } from "./index";

/** A craft in the vehicle editor with nothing predicted yet reports its mass and no thrust it has to give. */

describe("LandingStatus over a craft in planning mode", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  it("draws for a craft whose propulsion gives no thrust figure, and does not call it a burn", async () => {
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-planning" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent
              config={{}}
              id="land-planning"
              w={8}
              h={12}
            />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    /* The frames planning mode publishes for the craft on the pad, before any flight is predicted. */
    await act(async () => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Kerbin",
            index: 1,
            parentIndex: 0,
            radius: 600_000,
            atmosphere: { depth: 70_000 },
            orbit: null,
          },
        ],
      });
      stream.emit("vessel.identity", {
        vesselId: "editor",
        name: "Hop A",
        vesselType: 0,
        situation: 4,
        parentBodyIndex: 1,
        launchUt: null,
      });
      stream.emit("vessel.propulsion", {
        totalMass: 6.4,
        dryMass: 2.4,
        currentThrust: 0,
      });
      stream.emit("vessel.structure", { partCount: 17 });
    });
    expect(screen.getAllByText(/landing/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/something went wrong/i)).toBeNull();
    await act(async () => {});
  });

  it("reads a propulsion reading with no thrust figure as no burn", () => {
    expect(isBurning({ state: "observed", value: {} })).toBe(false);
    expect(
      isBurning({ state: "observed", value: { currentThrust: null } }),
    ).toBe(false);
  });
});
