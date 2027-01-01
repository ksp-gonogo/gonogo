import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

const MUN = { index: 3, name: "Mun", radius: 200_000, mu: 6.5138398e10 };

describe("LandingStatus: the round trip is the one from where the screen stands", () => {
  let restoreResizeObserver: () => void;
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  });
  afterEach(() => {
    restoreResizeObserver();
  });

  function renderWidget() {
    return render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "landing-pilot" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent id="landing-pilot" w={8} h={10} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  function emitMunDescent() {
    stream.emit("trackingStation.bodies", {
      bodies: [
        {
          name: MUN.name,
          index: MUN.index,
          parentIndex: 0,
          radius: MUN.radius,
          orbit: null,
        },
      ],
    });
    stream.emit("vessel.identity", {
      vesselId: "test-vessel",
      name: "Test Vessel",
      vesselType: 0,
      situation: Situation.SubOrbital,
      parentBodyIndex: MUN.index,
      launchUt: null,
    });
    stream.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: MUN.index,
        meta: { source: "vessel:test-vessel" },
        sma: 250_000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: MUN.mu,
      },
      { quality: Quality.Loaded },
    );
    // h=5km, descending 50 m/s with 540 m/s of mostly horizontal surface speed.
    stream.emit("vessel.flight", {
      latitude: 0,
      longitude: 0,
      altitudeAsl: 0,
      altitudeTerrain: 5000,
      verticalSpeed: -50,
      surfaceSpeed: 540,
      orbitalSpeed: 540,
      atmDensity: 0,
    });
    // aMax = availableThrust / totalMass = 20 m/s^2.
    stream.emit("vessel.propulsion", {
      totalMass: 1,
      dryMass: 0.5,
      currentThrust: 0,
      availableThrust: 20,
    });
  }

  async function fallFrom(vantage: string | undefined) {
    const view = renderWidget();
    await act(async () => {
      if (vantage) stream.client.setVantage(vantage);
    });
    await act(async () => {
      emitMunDescent();
      stream.emit("comms.delay", { oneWaySeconds: 47, source: 1 });
      stream.emit("commandCentre.activeVesselDelay", {
        centres: [{ id: "ground:Woomera", oneWaySeconds: 2 }],
      });
    });
    await flushResizeObservers();
    return () => visibleText(view.container);
  }

  it("states home's round trip at home", async () => {
    const text = await fallFrom(undefined);
    expect(text()).toContain("RT 1min 34s");
    expect(screen.getByText("AUTONOMOUS")).toBeInTheDocument();
  });

  it("states no round trip and no delay role aboard the craft, where a command takes no time", async () => {
    const text = await fallFrom("vessel:test-vessel");
    expect(text()).toContain("Mun");
    expect(text()).not.toMatch(/\bRT\b/);
    expect(screen.queryByText("AUTONOMOUS")).toBeNull();
  });

  it("states a command centre's own round trip where that centre has one", async () => {
    const text = await fallFrom("ground:Woomera");
    expect(text()).toContain("RT 4s");
    expect(screen.queryByText("AUTONOMOUS")).toBeNull();
  });
});
